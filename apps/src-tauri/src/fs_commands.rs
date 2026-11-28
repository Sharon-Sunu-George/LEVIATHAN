use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileNode {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub extension: Option<String>,
}

const IGNORED_DIRS: &[&str] = &[
    "node_modules",
    ".git",
    "target",
    "__pycache__",
    ".venv",
    "dist",
];

fn canonicalize_within_workspace(
    workspace_root: &str,
    target_path: &str,
    must_exist: bool,
) -> Result<PathBuf, String> {
    let root = fs::canonicalize(workspace_root)
        .map_err(|e| format!("Invalid workspace root '{}': {}", workspace_root, e))?;

    let candidate = Path::new(target_path);
    let resolved = if must_exist {
        fs::canonicalize(candidate)
            .map_err(|e| format!("Path not found '{}': {}", target_path, e))?
    } else if candidate.exists() {
        fs::canonicalize(candidate)
            .map_err(|e| format!("Failed to resolve '{}': {}", target_path, e))?
    } else {
        let parent = candidate
            .parent()
            .ok_or_else(|| format!("Invalid target path '{}'", target_path))?;
        let file_name = candidate
            .file_name()
            .ok_or_else(|| format!("Invalid file name in '{}'", target_path))?;
        if !parent.exists() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create parent directory: {}", e))?;
        }
        let canon_parent = fs::canonicalize(parent)
            .map_err(|e| format!("Invalid parent directory: {}", e))?;
        canon_parent.join(file_name)
    };

    if !resolved.starts_with(&root) {
        return Err(format!(
            "Access denied: '{}' is outside workspace '{}'",
            resolved.display(),
            root.display()
        ));
    }

    Ok(resolved)
}

#[tauri::command]
pub fn read_dir_tree(workspace_root: String, dir_path: String) -> Result<Vec<FileNode>, String> {
    let dir = canonicalize_within_workspace(&workspace_root, &dir_path, true)?;
    if !dir.is_dir() {
        return Err(format!("'{}' is not a directory", dir.display()));
    }

    let entries =
        fs::read_dir(&dir).map_err(|e| format!("Failed to read directory: {}", e))?;

    let mut nodes: Vec<FileNode> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        let is_dir = path.is_dir();

        if is_dir && IGNORED_DIRS.contains(&name.as_str()) {
            continue;
        }

        let extension = if is_dir {
            None
        } else {
            path.extension()
                .and_then(|e| e.to_str())
                .map(|s| s.to_lowercase())
        };

        nodes.push(FileNode {
            name,
            path: path.to_string_lossy().to_string(),
            is_dir,
            extension,
        });
    }

    nodes.sort_by(|a, b| match (a.is_dir, b.is_dir) {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
    });

    Ok(nodes)
}

#[tauri::command]
pub fn read_file_content(workspace_root: String, file_path: String) -> Result<String, String> {
    let path = canonicalize_within_workspace(&workspace_root, &file_path, true)?;
    if !path.is_file() {
        return Err(format!("'{}' is not a file", path.display()));
    }

    let bytes = fs::read(&path).map_err(|e| format!("Failed to read file: {}", e))?;
    if bytes.len() > 2 * 1024 * 1024 {
        return Err("File exceeds 2 MB preview limit".to_string());
    }
    if bytes.iter().take(4096).any(|&b| b == 0) {
        return Err("Binary file cannot be displayed in text editor".to_string());
    }

    String::from_utf8(bytes)
        .map_err(|_| "File is not valid UTF-8 and cannot be displayed in text editor".to_string())
}

#[tauri::command]
pub fn write_file_content(
    workspace_root: String,
    file_path: String,
    content: String,
) -> Result<(), String> {
    let path = canonicalize_within_workspace(&workspace_root, &file_path, false)?;
    fs::write(&path, content.as_bytes())
        .map_err(|e| format!("Failed to write file '{}': {}", path.display(), e))
}

#[tauri::command]
pub fn create_fs_entry(
    workspace_root: String,
    target_path: String,
    is_dir: bool,
) -> Result<(), String> {
    let path = canonicalize_within_workspace(&workspace_root, &target_path, false)?;
    if path.exists() {
        return Err(format!("'{}' already exists", path.display()));
    }
    if is_dir {
        fs::create_dir_all(&path)
            .map_err(|e| format!("Failed to create directory: {}", e))
    } else {
        fs::write(&path, b"").map_err(|e| format!("Failed to create file: {}", e))
    }
}

#[tauri::command]
pub fn rename_fs_entry(
    workspace_root: String,
    old_path: String,
    new_path: String,
) -> Result<(), String> {
    let src = canonicalize_within_workspace(&workspace_root, &old_path, true)?;
    let dst = canonicalize_within_workspace(&workspace_root, &new_path, false)?;
    if dst.exists() {
        return Err(format!("Destination '{}' already exists", dst.display()));
    }
    fs::rename(&src, &dst).map_err(|e| format!("Failed to rename: {}", e))
}

#[tauri::command]
pub fn delete_fs_entry(workspace_root: String, target_path: String) -> Result<(), String> {
    let path = canonicalize_within_workspace(&workspace_root, &target_path, true)?;
    let root = fs::canonicalize(&workspace_root)
        .map_err(|e| format!("Invalid workspace root: {}", e))?;
    if path == root {
        return Err("Cannot delete the workspace root directory".to_string());
    }
    if path.is_dir() {
        fs::remove_dir_all(&path).map_err(|e| format!("Failed to delete directory: {}", e))
    } else {
        fs::remove_file(&path).map_err(|e| format!("Failed to delete file: {}", e))
    }
}
