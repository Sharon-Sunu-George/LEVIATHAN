use std::path::PathBuf;
use std::time::Duration;

const DEFAULT_BASE_URL: &str = "http://127.0.0.1:3001/v1";

pub struct FreeLLMOpenCodeEnv {
    pub api_key: String,
    pub config_content: String,
}

fn default_dpapi_key_path() -> Option<PathBuf> {
    if let Ok(override_path) = std::env::var("FREELLMAPI_DPAPI_PATH") {
        let trimmed = override_path.trim();
        if !trimmed.is_empty() {
            return Some(PathBuf::from(trimmed));
        }
    }
    let profile = std::env::var("USERPROFILE").ok()?;
    Some(
        PathBuf::from(profile)
            .join(".claude")
            .join("secrets")
            .join("freellmapi.clixml"),
    )
}

fn read_text_auto_encoding(path: &std::path::Path) -> Option<String> {
    let bytes = std::fs::read(path).ok()?;
    if bytes.len() >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE {
        let u16s: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        String::from_utf16(&u16s).ok()
    } else if bytes.len() >= 2 && bytes[0] == 0xFE && bytes[1] == 0xFF {
        let u16s: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
            .collect();
        String::from_utf16(&u16s).ok()
    } else {
        String::from_utf8(bytes).ok()
    }
}

fn extract_ss_hex(xml: &str) -> Option<String> {
    let open_idx = xml.find("<SS")?;
    let after_open = &xml[open_idx..];
    let gt_offset = after_open.find('>')?;
    let rest = &after_open[gt_offset + 1..];
    let end = rest.find("</SS>")?;
    let hex = rest[..end].trim();
    if hex.is_empty() {
        None
    } else {
        Some(hex.to_string())
    }
}

fn decode_hex(hex: &str) -> Option<Vec<u8>> {
    let clean: String = hex.chars().filter(|c| !c.is_whitespace()).collect();
    if clean.len() % 2 != 0 {
        return None;
    }
    let mut out = Vec::with_capacity(clean.len() / 2);
    for i in (0..clean.len()).step_by(2) {
        let byte = u8::from_str_radix(&clean[i..i + 2], 16).ok()?;
        out.push(byte);
    }
    Some(out)
}

#[cfg(windows)]
fn dpapi_unprotect(blob: &[u8]) -> Option<String> {
    use std::ffi::c_void;

    #[repr(C)]
    struct DataBlob {
        cb_data: u32,
        pb_data: *mut u8,
    }

    #[link(name = "crypt32")]
    unsafe extern "system" {
        fn CryptUnprotectData(
            p_data_in: *const DataBlob,
            ppsz_data_descr: *mut *mut u16,
            p_optional_entropy: *const DataBlob,
            pv_reserved: *mut c_void,
            p_prompt_struct: *mut c_void,
            dw_flags: u32,
            p_data_out: *mut DataBlob,
        ) -> i32;
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn LocalFree(h_mem: *mut c_void) -> *mut c_void;
    }

    let mut in_buf = blob.to_vec();
    let data_in = DataBlob {
        cb_data: in_buf.len() as u32,
        pb_data: in_buf.as_mut_ptr(),
    };
    let mut data_out = DataBlob {
        cb_data: 0,
        pb_data: std::ptr::null_mut(),
    };

    let ok = unsafe {
        CryptUnprotectData(
            &data_in,
            std::ptr::null_mut(),
            std::ptr::null(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            0,
            &mut data_out,
        )
    };
    if ok == 0 || data_out.pb_data.is_null() {
        return None;
    }

    let decrypted_bytes =
        unsafe { std::slice::from_raw_parts(data_out.pb_data, data_out.cb_data as usize).to_vec() };
    unsafe {
        LocalFree(data_out.pb_data as *mut c_void);
    }

    if decrypted_bytes.len() % 2 != 0 {
        return None;
    }
    let u16s: Vec<u16> = decrypted_bytes
        .chunks_exact(2)
        .map(|c| u16::from_le_bytes([c[0], c[1]]))
        .collect();
    let s = String::from_utf16(&u16s).ok()?.trim().to_string();
    if s.is_empty() { None } else { Some(s) }
}

#[cfg(not(windows))]
fn dpapi_unprotect(_blob: &[u8]) -> Option<String> {
    None
}

/// Load the existing FreeLLMAPI unified API key strictly in memory.
/// Never writes, duplicates, or logs the key.
pub fn load_freellmapi_key() -> Option<String> {
    if let Ok(env_key) = std::env::var("FREELLMAPI_API_KEY") {
        let trimmed = env_key.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }

    let path = default_dpapi_key_path()?;
    let xml = read_text_auto_encoding(&path)?;
    let hex = extract_ss_hex(&xml)?;
    let blob = decode_hex(&hex)?;
    dpapi_unprotect(&blob)
}

/// Build the merged OpenCode env variables (`FREELLMAPI_API_KEY` + `OPENCODE_CONFIG_CONTENT`)
/// using live model discovery from FreeLLMAPI's `/models` endpoint.
/// Returns `None` if FreeLLMAPI is unreachable or no DPAPI key is available, so OpenCode
/// always starts cleanly with Ollama and OpenCode models preserved.
pub async fn build_opencode_env() -> Option<FreeLLMOpenCodeEnv> {
    let api_key = load_freellmapi_key()?;
    let base_url = std::env::var("FREELLMAPI_BASE_URL")
        .ok()
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_BASE_URL.to_string());

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(4))
        .build()
        .ok()?;

    let resp = client
        .get(format!("{}/models", base_url))
        .bearer_auth(&api_key)
        .send()
        .await
        .ok()?;

    if !resp.status().is_success() {
        return None;
    }

    let payload = resp.json::<serde_json::Value>().await.ok()?;
    let items = payload.get("data")?.as_array()?;

    let mut models_map = serde_json::Map::new();
    for item in items {
        let available = item
            .get("available")
            .and_then(|v| v.as_bool())
            .unwrap_or(true);
        if !available {
            continue;
        }
        let Some(id) = item.get("id").and_then(|v| v.as_str()).map(|s| s.trim()) else {
            continue;
        };
        if id.is_empty() {
            continue;
        }

        let name = item
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or(id);

        let supports_tools = item
            .get("supported_parameters")
            .and_then(|v| v.as_array())
            .map(|arr| arr.iter().any(|p| p.as_str() == Some("tools")))
            .unwrap_or(false);

        let mut model_obj = serde_json::Map::new();
        model_obj.insert("id".to_string(), serde_json::Value::String(id.to_string()));
        model_obj.insert("name".to_string(), serde_json::Value::String(name.to_string()));
        model_obj.insert("tool_call".to_string(), serde_json::Value::Bool(supports_tools));

        if let Some(ctx) = item
            .get("context_window")
            .or_else(|| item.get("context_length"))
            .and_then(|v| v.as_u64())
        {
            model_obj.insert(
                "limit".to_string(),
                serde_json::json!({ "context": ctx, "output": 8192 }),
            );
        }

        models_map.insert(id.to_string(), serde_json::Value::Object(model_obj));
    }

    if models_map.is_empty() {
        return None;
    }

    let config = serde_json::json!({
        "provider": {
            "freellmapi": {
                "name": "FreeLLMAPI",
                "npm": "@ai-sdk/openai-compatible",
                "options": {
                    "baseURL": base_url,
                    "apiKey": "{env:FREELLMAPI_API_KEY}"
                },
                "models": models_map
            }
        }
    });

    Some(FreeLLMOpenCodeEnv {
        api_key,
        config_content: serde_json::to_string(&config).ok()?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_loads_dpapi_clixml_utf16le() {
        let key = load_freellmapi_key();
        assert!(key.is_some(), "Expected DPAPI key to load from UTF-16 LE clixml");
        let len = key.unwrap().len();
        assert!(len > 10, "Expected non-empty key (len={})", len);
    }

    #[test]
    fn test_build_opencode_env_live() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let env = rt.block_on(build_opencode_env());
        assert!(env.is_some(), "Expected build_opencode_env to succeed against live FreeLLMAPI");
        let cfg: serde_json::Value = serde_json::from_str(&env.unwrap().config_content).unwrap();
        let count = cfg["provider"]["freellmapi"]["models"].as_object().unwrap().len();
        assert!(count > 0, "Expected at least 1 FreeLLMAPI model in OPENCODE_CONFIG_CONTENT");
        println!("FREELLMAPI_OPENCODE_MODELS_COUNT={}", count);
    }
}
