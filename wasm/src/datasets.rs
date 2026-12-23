//! Session-scoped in-memory dataset store for the Rust/WASM runtime backend.
//!
//! Node results reference datasets by opaque ids. Steps that share one row
//! allocation share one entry, which costs a pointer comparison instead of
//! hashing the rows. The store is bounded and evicts by LRU; an evicted dataset
//! simply loses preview availability and is re-registered on the next execution
//! of the producing step.

use serde::Deserialize;
use serde_json::{json, Value};
use std::cell::RefCell;
use std::collections::{HashMap, VecDeque};
use std::rc::Rc;

pub(crate) const DEFAULT_PREVIEW_LIMIT: usize = 50;
pub(crate) const MAX_PREVIEW_LIMIT: usize = 1000;
const MAX_DATASET_ENTRIES: usize = 64;
// The interface receives only the first rows of a node and reads the rest from
// here, so a dataset the app accepts as a source has to fit.
const MAX_DATASET_BYTES: usize = 64 * 1024 * 1024;

/// How `text` writes the rows out.
#[derive(Debug, Deserialize, Clone, Copy, Default)]
#[serde(rename_all = "snake_case")]
pub(crate) enum TextFormat {
    #[default]
    Json,
    /// One `value` per line, the way a plain list is shown.
    Lines,
}

struct StoredDataset {
    kind: &'static str,
    items: Rc<[Value]>,
    approximate_bytes: usize,
}

#[derive(Default)]
struct DatasetStore {
    entries: HashMap<String, StoredDataset>,
    lru: VecDeque<String>,
    approximate_bytes: usize,
    last_id: u64,
}

thread_local! {
    static DATASETS: RefCell<DatasetStore> = RefCell::new(DatasetStore::default());
}

/// Estimates the JSON size of rows without writing them out.
pub(crate) fn approximate_bytes(items: &[Value]) -> usize {
    items.iter().map(|item| value_bytes(item) + 1).sum()
}

fn value_bytes(value: &Value) -> usize {
    match value {
        Value::Null | Value::Bool(_) => 5,
        Value::Number(number) => number.as_str().len(),
        Value::String(text) => text.len() + 2,
        Value::Array(items) => approximate_bytes(items) + 2,
        Value::Object(fields) => fields
            .iter()
            .map(|(name, value)| name.len() + 4 + value_bytes(value))
            .sum::<usize>()
            + 2,
    }
}

fn touch(store: &mut DatasetStore, dataset_id: &str) {
    store.lru.retain(|candidate| candidate != dataset_id);
    store.lru.push_back(dataset_id.to_owned());
}

fn evict_until_fits(store: &mut DatasetStore, incoming_bytes: usize) {
    while store.entries.len() >= MAX_DATASET_ENTRIES
        || store.approximate_bytes + incoming_bytes > MAX_DATASET_BYTES
    {
        let Some(oldest) = store.lru.pop_front() else {
            break;
        };
        if let Some(removed) = store.entries.remove(&oldest) {
            store.approximate_bytes = store
                .approximate_bytes
                .saturating_sub(removed.approximate_bytes);
        }
    }
}

/// Keeps node output data and returns its `{dataset_id, kind}` reference, or
/// `None` when the data is too large. A missing reference only disables
/// on-demand preview. `previous_id` brings an evicted dataset back under the id
/// its cached result already carries.
pub(crate) fn register(
    kind: &'static str,
    items: &Rc<[Value]>,
    approximate_bytes: usize,
    previous_id: Option<&str>,
) -> Option<Value> {
    if approximate_bytes > MAX_DATASET_BYTES {
        return None;
    }
    DATASETS.with(|datasets| {
        let mut store = datasets.borrow_mut();
        let shared = store
            .entries
            .iter()
            .find(|(_, entry)| Rc::ptr_eq(&entry.items, items))
            .map(|(id, _)| id.clone());
        let dataset_id = if let Some(id) = shared {
            touch(&mut store, &id);
            id
        } else {
            let id = previous_id.map(str::to_owned).unwrap_or_else(|| {
                store.last_id += 1;
                format!("ds-{}", store.last_id)
            });
            evict_until_fits(&mut store, approximate_bytes);
            store.approximate_bytes += approximate_bytes;
            store.lru.push_back(id.clone());
            store.entries.insert(
                id.clone(),
                StoredDataset {
                    kind,
                    items: Rc::clone(items),
                    approximate_bytes,
                },
            );
            id
        };
        Some(json!({ "dataset_id": dataset_id, "kind": kind }))
    })
}

/// Reports whether a dataset is still resident, refreshing its LRU position.
/// Lets a cached step keep its existing reference.
pub(crate) fn retain(dataset_id: &str) -> bool {
    DATASETS.with(|datasets| {
        let mut store = datasets.borrow_mut();
        if !store.entries.contains_key(dataset_id) {
            return false;
        }
        touch(&mut store, dataset_id);
        true
    })
}

/// Writes rows the way the interface shows them. Numbers keep their digits and
/// objects their field order, which reading the rows as JavaScript values loses.
pub(crate) fn rows_text(rows: &[Value]) -> String {
    serde_json::to_string_pretty(rows).unwrap_or_default()
}

/// Returns one page of a stored dataset in the engine response shape.
pub(crate) fn preview(dataset_id: &str, offset: usize, limit: Option<usize>) -> Value {
    let limit = limit.unwrap_or(DEFAULT_PREVIEW_LIMIT).min(MAX_PREVIEW_LIMIT);
    DATASETS.with(|datasets| {
        let mut store = datasets.borrow_mut();
        let Some(entry) = store.entries.get(dataset_id) else {
            return not_resident();
        };
        let items: Vec<Value> = entry.items.iter().skip(offset).take(limit).cloned().collect();
        let response = json!({
            "ok": true,
            "dataset_id": dataset_id,
            "kind": entry.kind,
            "text": rows_text(&items),
            "items": items,
            "total_items": entry.items.len(),
            "truncated": entry.items.len() > offset.saturating_add(limit),
        });
        touch(&mut store, dataset_id);
        response
    })
}

fn not_resident() -> Value {
    json!({
        "ok": false,
        "error": {
            "message": "Данные этого блока уже выгружены из памяти, запустите граф ещё раз",
            "line": 0,
            "column": 0,
        },
    })
}

/// Writes out every row, so that copying does not depend on what is on screen.
pub(crate) fn text(dataset_id: &str, format: TextFormat) -> Value {
    DATASETS.with(|datasets| {
        let mut store = datasets.borrow_mut();
        let Some(entry) = store.entries.get(dataset_id) else {
            return not_resident();
        };
        let text = match format {
            TextFormat::Json => rows_text(&entry.items),
            TextFormat::Lines => entry
                .items
                .iter()
                .filter_map(|item| item.get("value").unwrap_or(item).as_str())
                .collect::<Vec<_>>()
                .join("\n"),
        };
        touch(&mut store, dataset_id);
        json!({ "ok": true, "text": text })
    })
}

/// Drops the listed datasets and reports how many entries were actually removed.
pub(crate) fn release(dataset_ids: &[String]) -> Value {
    let released = DATASETS.with(|datasets| {
        let mut store = datasets.borrow_mut();
        let mut released = 0usize;
        for dataset_id in dataset_ids {
            if let Some(removed) = store.entries.remove(dataset_id) {
                store.approximate_bytes = store
                    .approximate_bytes
                    .saturating_sub(removed.approximate_bytes);
                store.lru.retain(|candidate| candidate != dataset_id);
                released += 1;
            }
        }
        released
    });
    json!({"ok": true, "released": released})
}

#[cfg(test)]
pub(crate) fn clear() {
    DATASETS.with(|datasets| {
        let mut store = datasets.borrow_mut();
        store.entries.clear();
        store.lru.clear();
        store.approximate_bytes = 0;
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rows(count: usize) -> Rc<[Value]> {
        (0..count).map(|index| json!({"id": index})).collect()
    }

    fn keep(items: &Rc<[Value]>) -> Option<Value> {
        register("records", items, approximate_bytes(items), None)
    }

    #[test]
    fn steps_sharing_rows_share_one_previewable_dataset() {
        clear();
        let shared = rows(3);
        let first = keep(&shared).unwrap();
        assert_eq!(first, keep(&shared).unwrap());
        assert_ne!(first, keep(&rows(3)).unwrap());

        let dataset_id = first["dataset_id"].as_str().unwrap();
        let sample = preview(dataset_id, 0, Some(2));
        assert_eq!(sample["ok"], true);
        assert_eq!(sample["items"].as_array().unwrap().len(), 2);
        assert_eq!(sample["total_items"], 3);
        assert_eq!(sample["truncated"], true);

        let full = preview(dataset_id, 0, None);
        assert_eq!(full["items"].as_array().unwrap().len(), 3);
        assert_eq!(full["truncated"], false);
    }

    #[test]
    fn released_and_unknown_datasets_fail_preview() {
        clear();
        let reference = keep(&rows(1)).unwrap();
        let dataset_id = reference["dataset_id"].as_str().unwrap().to_owned();
        assert_eq!(release(&[dataset_id.clone()])["released"], 1);
        assert_eq!(release(&[dataset_id.clone()])["released"], 0);
        assert_eq!(preview(&dataset_id, 0, None)["ok"], false);
        assert_eq!(preview("ds-missing", 0, None)["ok"], false);
    }

    #[test]
    fn store_evicts_least_recently_used_entries() {
        clear();
        let mut ids = Vec::new();
        for index in 0..=MAX_DATASET_ENTRIES {
            let reference = keep(&Rc::from([json!({"unique": index})])).unwrap();
            ids.push(reference["dataset_id"].as_str().unwrap().to_owned());
        }
        assert_eq!(preview(&ids[0], 0, None)["ok"], false);
        assert_eq!(preview(ids.last().unwrap(), 0, None)["ok"], true);
    }

    #[test]
    fn retain_reports_residency_and_protects_from_eviction() {
        clear();
        let kept = keep(&Rc::from([json!({"unique": "kept"})])).unwrap();
        let kept_id = kept["dataset_id"].as_str().unwrap().to_owned();
        let doomed = keep(&Rc::from([json!({"unique": "doomed"})])).unwrap();
        let doomed_id = doomed["dataset_id"].as_str().unwrap().to_owned();

        // Every later insert re-touches `kept`, so `doomed` becomes the oldest entry.
        for index in 0..MAX_DATASET_ENTRIES {
            assert!(retain(&kept_id));
            keep(&Rc::from([json!({"filler": index})])).unwrap();
        }
        assert!(retain(&kept_id));
        assert!(!retain(&doomed_id));
        assert!(!retain("ds-never-registered"));
    }

    #[test]
    fn oversized_dataset_is_not_registered() {
        clear();
        let oversized = Rc::from([json!({"payload": "x".repeat(MAX_DATASET_BYTES + 1)})]);
        assert!(keep(&oversized).is_none());
    }

    #[test]
    fn pages_cover_the_dataset_without_gaps() {
        clear();
        let reference = keep(&rows(5)).unwrap();
        let dataset_id = reference["dataset_id"].as_str().unwrap();
        let page = |offset| preview(dataset_id, offset, Some(2));
        assert_eq!(page(0)["items"], json!([{"id": 0}, {"id": 1}]));
        assert_eq!(page(2)["items"], json!([{"id": 2}, {"id": 3}]));
        assert_eq!(page(2)["truncated"], true);
        assert_eq!(page(4)["items"], json!([{"id": 4}]));
        assert_eq!(page(4)["truncated"], false);
        assert_eq!(page(9)["items"], json!([]));
        assert_eq!(page(usize::MAX)["truncated"], false);
    }

    #[test]
    fn an_evicted_dataset_returns_under_its_previous_id() {
        clear();
        let items = rows(1);
        let reference = keep(&items).unwrap();
        let dataset_id = reference["dataset_id"].as_str().unwrap();
        release(&[dataset_id.to_owned()]);
        assert_eq!(
            register("records", &items, 1, Some(dataset_id)).unwrap(),
            reference
        );
        assert_eq!(preview(dataset_id, 0, None)["ok"], true);
    }

    #[test]
    fn preview_limit_is_clamped() {
        clear();
        let reference = keep(&rows(MAX_PREVIEW_LIMIT + 5)).unwrap();
        let dataset_id = reference["dataset_id"].as_str().unwrap();
        let sample = preview(dataset_id, 0, Some(usize::MAX));
        assert_eq!(
            sample["items"].as_array().unwrap().len(),
            MAX_PREVIEW_LIMIT
        );
        assert_eq!(sample["truncated"], true);
    }
}
