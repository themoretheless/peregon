//! Parsed documents waiting for the plan that follows their analysis.
//!
//! A changed source is analyzed first and executed right after, and several
//! steps of one plan may read different arrays of it. Keeping the parsed
//! document in between lets all of them share a single parse. The rows are moved
//! out, not copied, and the plan drops what is left when it ends.

use super::SourceFormat;
use serde_json::Value;
use std::cell::RefCell;

/// Bounds documents whose plan never runs, for example of a detached block.
const MAX_WAITING_BYTES: usize = 32 * 1024 * 1024;

struct ParsedDocument {
    text: String,
    format: SourceFormat,
    csv_delimiter: String,
    value: Value,
    taken_paths: Vec<String>,
}

pub(crate) enum RowsProblem {
    PathNotFound,
    NotRecords,
}

thread_local! {
    static DOCUMENTS: RefCell<Vec<ParsedDocument>> = const { RefCell::new(Vec::new()) };
}

pub(crate) fn remember(text: String, format: SourceFormat, csv_delimiter: String, value: Value) {
    DOCUMENTS.with(|documents| {
        let mut documents = documents.borrow_mut();
        documents.retain(|known| !known.matches(&text, format, &csv_delimiter));
        documents.push(ParsedDocument {
            text,
            format,
            csv_delimiter,
            value,
            taken_paths: Vec::new(),
        });
        while documents.len() > 1
            && documents.iter().map(|known| known.text.len()).sum::<usize>() > MAX_WAITING_BYTES
        {
            documents.remove(0);
        }
    });
}

/// Moves the rows at `path` out of a remembered document. `None` means that the
/// text has to be parsed: it is unknown, or an earlier step took these rows.
pub(crate) fn take_rows(
    text: &str,
    format: SourceFormat,
    csv_delimiter: &str,
    path: &str,
) -> Option<Result<Vec<Value>, RowsProblem>> {
    DOCUMENTS.with(|documents| {
        let mut documents = documents.borrow_mut();
        let document = documents
            .iter_mut()
            .find(|known| known.matches(text, format, csv_delimiter))?;
        if document.taken_paths.iter().any(|taken| overlaps(taken, path)) {
            return None;
        }
        let rows = rows_at(&mut document.value, path);
        if rows.is_ok() {
            document.taken_paths.push(path.to_owned());
        }
        Some(rows)
    })
}

pub(crate) fn clear() {
    DOCUMENTS.with(|documents| documents.borrow_mut().clear());
}

pub(crate) fn rows_at(value: &mut Value, path: &str) -> Result<Vec<Value>, RowsProblem> {
    match value.pointer_mut(path) {
        Some(Value::Array(items)) => Ok(std::mem::take(items)),
        Some(_) => Err(RowsProblem::NotRecords),
        None => Err(RowsProblem::PathNotFound),
    }
}

impl ParsedDocument {
    fn matches(&self, text: &str, format: SourceFormat, csv_delimiter: &str) -> bool {
        self.format == format
            && (format != SourceFormat::Csv || self.csv_delimiter == csv_delimiter)
            && self.text == text
    }
}

/// Whether one JSON pointer equals the other or leads into it.
fn overlaps(left: &str, right: &str) -> bool {
    let leads_to = |outer: &str, inner: &str| {
        inner
            .strip_prefix(outer)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
    };
    leads_to(left, right) || leads_to(right, left)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn remember_json(value: Value) -> String {
        let text = value.to_string();
        remember(text.clone(), SourceFormat::Json, ",".to_owned(), value);
        text
    }

    fn take(text: &str, path: &str) -> Option<Vec<Value>> {
        take_rows(text, SourceFormat::Json, ",", path).and_then(Result::ok)
    }

    #[test]
    fn each_array_is_taken_once() {
        clear();
        let text = remember_json(json!({"a": [1], "ab": [2], "b": [[3]]}));
        assert_eq!(take(&text, "/a"), Some(vec![json!(1)]));
        assert_eq!(take(&text, "/ab"), Some(vec![json!(2)]));
        assert_eq!(take(&text, "/a"), None);
        assert_eq!(take(&text, "/b"), Some(vec![json!([3])]));
        assert_eq!(take(&text, "/b/0"), None);
        assert!(take_rows(&text, SourceFormat::Json, ",", "").is_none());
    }

    #[test]
    fn another_text_or_format_is_not_served() {
        clear();
        let text = remember_json(json!([1]));
        assert!(take_rows("[2]", SourceFormat::Json, ",", "").is_none());
        assert!(take_rows(&text, SourceFormat::Csv, ",", "").is_none());
        clear();
        assert_eq!(take(&text, ""), None);
    }

    #[test]
    fn waiting_documents_are_bounded_but_the_latest_stays() {
        clear();
        let first = remember_json(json!([1]));
        let large = " ".repeat(MAX_WAITING_BYTES + 1);
        remember(large.clone(), SourceFormat::Json, ",".to_owned(), json!([2]));
        assert_eq!(take(&first, ""), None);
        assert_eq!(take(&large, ""), Some(vec![json!(2)]));
        clear();
    }
}
