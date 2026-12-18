use std::{
    fs,
    path::{Path, PathBuf},
};

use serde_json::{json, Value};
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// 画像のファイル名(フォルダーを含まない、英数字と - _ . だけ)
fn valid_file(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && !name.starts_with('.')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
}

fn write_json(path: &Path, value: &Value) -> Result<(), String> {
    let tmp = path.with_extension("json.tmp");
    let text = serde_json::to_string_pretty(value).map_err(err)?;
    fs::write(&tmp, text).map_err(err)?;
    fs::rename(&tmp, path).map_err(err)
}

// ---------------------------------------------------------------- 設定

fn settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(err)?;
    fs::create_dir_all(&dir).map_err(err)?;
    Ok(dir.join("settings.json"))
}

/// 設定。まだファイルがなければ null
#[tauri::command]
fn load_settings(app: AppHandle) -> Result<Value, String> {
    let path = settings_path(&app)?;
    if !path.exists() {
        return Ok(Value::Null);
    }
    let text = fs::read_to_string(path).map_err(err)?;
    serde_json::from_str(&text).map_err(err)
}

#[tauri::command]
fn save_settings(app: AppHandle, settings: Value) -> Result<(), String> {
    write_json(&settings_path(&app)?, &settings)
}

// ---------------------------------------------------------------- 比較の履歴

fn runs_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(err)?.join("runs");
    fs::create_dir_all(&dir).map_err(err)?;
    Ok(dir)
}

fn run_dir(root: &Path, id: &str) -> Result<PathBuf, String> {
    if !valid_id(id) {
        return Err("invalid run id".into());
    }
    Ok(root.join(id))
}

/// 一覧に出す分だけを取り出す(画像は最初の8枚)
fn summarize(run: &Value) -> Value {
    let results = run["results"].as_array().cloned().unwrap_or_default();
    let images: Vec<Value> = results
        .iter()
        .filter(|r| r["image"].is_string())
        .take(8)
        .map(|r| json!({ "profileId": r["profileId"], "name": r["name"], "image": r["image"] }))
        .collect();
    json!({
        "id": run["id"],
        "createdAt": run["createdAt"],
        "text": run["text"],
        "seed": run["seed"],
        "nsfw": run["nsfw"],
        "count": results.len(),
        "images": images,
    })
}

fn list_runs_in(root: &Path) -> Vec<Value> {
    let mut items: Vec<Value> = fs::read_dir(root)
        .map(|entries| {
            entries
                .filter_map(Result::ok)
                .filter(|e| e.path().is_dir() && valid_id(&e.file_name().to_string_lossy()))
                .filter_map(|e| fs::read_to_string(e.path().join("run.json")).ok())
                .filter_map(|t| serde_json::from_str::<Value>(&t).ok())
                .map(|r| summarize(&r))
                .collect()
        })
        .unwrap_or_default();
    items.sort_by(|a, b| {
        b["createdAt"]
            .as_str()
            .unwrap_or("")
            .cmp(a["createdAt"].as_str().unwrap_or(""))
    });
    items
}

/// 比較の一覧(新しい順)
#[tauri::command]
fn list_runs(app: AppHandle) -> Result<Vec<Value>, String> {
    Ok(list_runs_in(&runs_dir(&app)?))
}

#[tauri::command]
fn load_run(app: AppHandle, id: String) -> Result<Value, String> {
    let path = run_dir(&runs_dir(&app)?, &id)?.join("run.json");
    let text = fs::read_to_string(path).map_err(err)?;
    serde_json::from_str(&text).map_err(err)
}

#[tauri::command]
fn save_run(app: AppHandle, run: Value) -> Result<(), String> {
    let id = run["id"].as_str().ok_or("missing run id")?.to_string();
    let dir = run_dir(&runs_dir(&app)?, &id)?;
    fs::create_dir_all(&dir).map_err(err)?;
    write_json(&dir.join("run.json"), &run)
}

/// 消さずに .trash に移す(間違えて消しても戻せるように)
fn trash_run(root: &Path, id: &str) -> Result<(), String> {
    let dir = run_dir(root, id)?;
    if !dir.exists() {
        return Ok(());
    }
    let trash = root.join(".trash");
    fs::create_dir_all(&trash).map_err(err)?;
    let mut dest = trash.join(id);
    let mut n = 1;
    while dest.exists() {
        dest = trash.join(format!("{id}-{n}"));
        n += 1;
    }
    fs::rename(dir, dest).map_err(err)
}

#[tauri::command]
fn delete_run(app: AppHandle, id: String) -> Result<(), String> {
    trash_run(&runs_dir(&app)?, &id)
}

fn run_file(app: &AppHandle, id: &str, file: &str) -> Result<PathBuf, String> {
    if !valid_file(file) {
        return Err("invalid file name".into());
    }
    Ok(run_dir(&runs_dir(app)?, id)?.join(file))
}

/// 画像を保存する。本体は raw のバイト列、id と file はヘッダーで受け取る
#[tauri::command]
fn save_run_file(app: AppHandle, request: tauri::ipc::Request) -> Result<(), String> {
    let header = |name: &str| {
        request
            .headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string)
            .ok_or_else(|| format!("missing {name}"))
    };
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("file bytes expected".into());
    };
    let path = run_file(&app, &header("id")?, &header("file")?)?;
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(err)?;
    }
    fs::write(path, bytes).map_err(err)
}

#[tauri::command]
fn load_run_file(app: AppHandle, id: String, file: String) -> Result<tauri::ipc::Response, String> {
    let bytes = fs::read(run_file(&app, &id, &file)?).map_err(err)?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
fn open_runs_folder(app: AppHandle) -> Result<(), String> {
    let dir = runs_dir(&app)?;
    app.opener()
        .open_path(dir.to_string_lossy(), None::<&str>)
        .map_err(err)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init());

    // ウィンドウの位置とサイズは、終了時に保存して次回の起動時に復元する
    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_window_state::Builder::default().build());

    builder
        .invoke_handler(tauri::generate_handler![
            load_settings,
            save_settings,
            list_runs,
            load_run,
            save_run,
            delete_run,
            save_run_file,
            load_run_file,
            open_runs_folder
        ])
        .run(tauri::generate_context!())
        .expect("error while running Freyja");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("freyja-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn rejects_bad_names() {
        assert!(valid_id("abc_123-x"));
        assert!(!valid_id("../x"));
        assert!(!valid_id(""));
        assert!(valid_file("p1.png"));
        assert!(!valid_file("../p1.png"));
        assert!(!valid_file("a/b.png"));
        assert!(!valid_file(".hidden"));
    }

    #[test]
    fn lists_newest_first_and_skips_trash() {
        let root = temp("list");
        for (id, at) in [("a1", "2026-01-01"), ("b2", "2026-02-01")] {
            fs::create_dir_all(root.join(id)).unwrap();
            let run = json!({ "id": id, "createdAt": at, "text": "t", "seed": 1,
                "results": [{ "profileId": "p", "name": "M", "image": "p.png" }, { "profileId": "q", "name": "N" }] });
            fs::write(root.join(id).join("run.json"), run.to_string()).unwrap();
        }
        trash_run(&root, "a1").unwrap();
        let list = list_runs_in(&root);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0]["id"], "b2");
        assert_eq!(list[0]["count"], 2);
        assert_eq!(list[0]["images"].as_array().unwrap().len(), 1);
        assert!(root.join(".trash").join("a1").exists());
        let _ = fs::remove_dir_all(&root);
    }
}
