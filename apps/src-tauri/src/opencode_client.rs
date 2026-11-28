use std::time::Duration;
use futures_util::StreamExt;
use tauri::ipc::Channel;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use crate::opencode_types::{
    DeveloperStreamEvent, DiscoveredOpenCodeModel, MessagePart, ModelConfig, OpenCodeMessage,
    OpenCodeSession, PermissionRequest, RawOpenCodeEvent,
};

#[derive(Clone)]
pub struct OpenCodeClient {
    base_url: String,
    auth_password: String,
    client: reqwest::Client,
}

impl OpenCodeClient {
    pub fn new(hostname: &str, port: u16, password: &str) -> Result<Self, String> {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|e| format!("Failed to create HTTP client: {}", e))?;

        Ok(Self {
            base_url: format!("http://{}:{}", hostname, port),
            auth_password: password.to_string(),
            client,
        })
    }

    /// List all OpenCode sessions, optionally filtered by directory
    pub async fn list_sessions(&self, directory: Option<&str>) -> Result<Vec<OpenCodeSession>, String> {
        let mut url = format!("{}/session", self.base_url);
        if let Some(dir) = directory {
            url = format!("{}?directory={}", url, urlencoding_encode(dir));
        }

        let resp = self
            .client
            .get(&url)
            .basic_auth("opencode", Some(&self.auth_password))
            .send()
            .await
            .map_err(|e| format!("Failed to fetch OpenCode sessions: {}", e))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let err_body = resp.text().await.unwrap_or_default();
            return Err(format!("OpenCode error (HTTP {}): {}", status, err_body));
        }

        resp.json::<Vec<OpenCodeSession>>()
            .await
            .map_err(|e| format!("Failed to parse sessions list: {}", e))
    }

    /// Fetch configured providers and models from OpenCode's /config/providers or /provider endpoint
    pub async fn list_models(&self) -> Result<Vec<DiscoveredOpenCodeModel>, String> {
        let mut results: Vec<DiscoveredOpenCodeModel> = Vec::new();
        for path in ["/config/providers", "/provider"] {
            let url = format!("{}{}", self.base_url, path);
            let Ok(resp) = self
                .client
                .get(&url)
                .basic_auth("opencode", Some(&self.auth_password))
                .send()
                .await
            else {
                continue;
            };
            if !resp.status().is_success() {
                continue;
            }
            let Ok(val) = resp.json::<serde_json::Value>().await else {
                continue;
            };

            let providers_val = val
                .get("providers")
                .or_else(|| val.get("all"))
                .unwrap_or(&val);

            if let Some(arr) = providers_val.as_array() {
                for p in arr {
                    extract_provider_models(p, None, &mut results);
                }
            } else if let Some(obj) = providers_val.as_object() {
                for (pid, p) in obj {
                    extract_provider_models(p, Some(pid.as_str()), &mut results);
                }
            }
            if !results.is_empty() {
                break;
            }
        }
        Ok(results)
    }

    /// Create a new OpenCode session associated with a project directory
    pub async fn create_session(
        &self,
        title: &str,
        directory: Option<&str>,
    ) -> Result<OpenCodeSession, String> {
        let mut url = format!("{}/session", self.base_url);
        if let Some(dir) = directory {
            url = format!("{}?directory={}", url, urlencoding_encode(dir));
        }

        let body = serde_json::json!({
            "title": title
        });

        let resp = self
            .client
            .post(&url)
            .basic_auth("opencode", Some(&self.auth_password))
            .header("Content-Type", "application/json")
            .json(&body)
            .send()
            .await
            .map_err(|e| format!("Failed to create OpenCode session: {}", e))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let err_body = resp.text().await.unwrap_or_default();
            return Err(format!("OpenCode create session error (HTTP {}): {}", status, err_body));
        }

        resp.json::<OpenCodeSession>()
            .await
            .map_err(|e| format!("Failed to parse created session: {}", e))
    }

    /// Retrieve session metadata
    pub async fn get_session(&self, session_id: &str) -> Result<OpenCodeSession, String> {
        let url = format!("{}/session/{}", self.base_url, session_id);
        let resp = self
            .client
            .get(&url)
            .basic_auth("opencode", Some(&self.auth_password))
            .send()
            .await
            .map_err(|e| format!("Failed to get session {}: {}", session_id, e))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let err_body = resp.text().await.unwrap_or_default();
            return Err(format!("OpenCode error (HTTP {}): {}", status, err_body));
        }

        resp.json::<OpenCodeSession>()
            .await
            .map_err(|e| format!("Failed to parse session info: {}", e))
    }

    /// Retrieve messages for a session (endpoint: GET /session/{id}/message)
    pub async fn get_session_messages(&self, session_id: &str) -> Result<Vec<OpenCodeMessage>, String> {
        let url = format!("{}/session/{}/message", self.base_url, session_id);
        let resp = self
            .client
            .get(&url)
            .basic_auth("opencode", Some(&self.auth_password))
            .send()
            .await
            .map_err(|e| format!("Failed to get messages for session {}: {}", session_id, e))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let err_body = resp.text().await.unwrap_or_default();
            return Err(format!("OpenCode error (HTTP {}): {}", status, err_body));
        }

        resp.json::<Vec<OpenCodeMessage>>()
            .await
            .map_err(|e| format!("Failed to parse session messages: {}", e))
    }

    /// Send a prompt asynchronously to a session (endpoint: POST /session/{id}/prompt_async)
    pub async fn send_prompt_async(
        &self,
        session_id: &str,
        prompt: &str,
        model: Option<&ModelConfig>,
        directory: Option<&str>,
    ) -> Result<(), String> {
        let mut url = format!("{}/session/{}/prompt_async", self.base_url, session_id);
        if let Some(dir) = directory {
            url = format!("{}?directory={}", url, urlencoding_encode(dir));
        }

        let default_model = ModelConfig::default();
        let selected_model = model.unwrap_or(&default_model);

        let body = serde_json::json!({
            "parts": [
                {
                    "type": "text",
                    "text": prompt
                }
            ],
            "model": {
                "providerID": selected_model.provider_id,
                "modelID": selected_model.model_id
            }
        });

        let resp = self
            .client
            .post(&url)
            .basic_auth("opencode", Some(&self.auth_password))
            .header("Content-Type", "application/json")
            .json(&body)
            .send()
            .await
            .map_err(|e| format!("Failed to submit prompt to OpenCode: {}", e))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let err_body = resp.text().await.unwrap_or_default();
            if err_body.trim().is_empty() {
                let log_tail = std::fs::read_to_string(std::env::temp_dir().join("opencode-server.log"))
                    .ok()
                    .and_then(|s| s.lines().last().map(|l| l.to_string()))
                    .unwrap_or_default();
                return Err(format!("OpenCode prompt error (HTTP {}): {}", status, log_tail));
            }
            return Err(format!("OpenCode prompt error (HTTP {}): {}", status, err_body));
        }

        Ok(())
    }

    /// Abort / cancel an active generation in a session (endpoint: POST /session/{id}/abort)
    pub async fn abort_session(&self, session_id: &str) -> Result<bool, String> {
        let url = format!("{}/session/{}/abort", self.base_url, session_id);
        let resp = self
            .client
            .post(&url)
            .basic_auth("opencode", Some(&self.auth_password))
            .send()
            .await
            .map_err(|e| format!("Failed to abort session {}: {}", session_id, e))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let err_body = resp.text().await.unwrap_or_default();
            return Err(format!("OpenCode abort error (HTTP {}): {}", status, err_body));
        }

        Ok(true)
    }

    /// Respond to a permission request (endpoint: POST /session/{id}/permissions/{permissionID})
    pub async fn respond_permission(
        &self,
        session_id: &str,
        permission_id: &str,
        response: &str,
        directory: Option<&str>,
    ) -> Result<bool, String> {
        // Enforce strict response validation
        if response != "once" && response != "always" && response != "reject" {
            return Err(format!(
                "Invalid permission response '{}'. Must be 'once', 'always', or 'reject'.",
                response
            ));
        }

        let mut url = format!(
            "{}/session/{}/permissions/{}",
            self.base_url, session_id, permission_id
        );
        if let Some(dir) = directory {
            url = format!("{}?directory={}", url, urlencoding_encode(dir));
        }

        let body = serde_json::json!({
            "response": response
        });

        let resp = self
            .client
            .post(&url)
            .basic_auth("opencode", Some(&self.auth_password))
            .header("Content-Type", "application/json")
            .json(&body)
            .send()
            .await
            .map_err(|e| format!("Failed to respond to permission {}: {}", permission_id, e))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let err_body = resp.text().await.unwrap_or_default();
            return Err(format!("OpenCode permission response error (HTTP {}): {}", status, err_body));
        }

        Ok(true)
    }

    /// Stream SSE events for a specific session and forward structured updates to Tauri Channel
    pub async fn stream_session(
        &self,
        target_session_id: &str,
        prompt: Option<&str>,
        model: Option<&ModelConfig>,
        directory: Option<&str>,
        channel: Channel<DeveloperStreamEvent>,
        cancel_flag: Arc<AtomicBool>,
    ) -> Result<(), String> {
        let streaming_client = reqwest::Client::builder()
            .build()
            .map_err(|e| format!("Failed to create streaming client: {}", e))?;

        let url = format!("{}/global/event", self.base_url);
        let mut req = streaming_client
            .get(&url)
            .basic_auth("opencode", Some(&self.auth_password));
        if let Some(dir) = directory {
            req = req.header("x-opencode-directory", urlencoding_encode(dir));
        }
        let resp = req
            .send()
            .await
            .map_err(|e| format!("Failed to connect to OpenCode event stream: {}", e))?;

        if !resp.status().is_success() {
            let err = format!("OpenCode event stream error: HTTP {}", resp.status());
            let _ = channel.send(DeveloperStreamEvent::Error {
                session_id: target_session_id.to_string(),
                message: err.clone(),
            });
            return Err(err);
        }

        // If prompt is provided, submit it now that the SSE stream is open and listening
        if let Some(p) = prompt {
            if let Err(e) = self.send_prompt_async(target_session_id, p, model, directory).await {
                let _ = channel.send(DeveloperStreamEvent::Error {
                    session_id: target_session_id.to_string(),
                    message: format!("Failed to start prompt: {}", e),
                });
                let _ = channel.send(DeveloperStreamEvent::Done {
                    session_id: target_session_id.to_string(),
                });
                return Err(e);
            }
        }

        let mut byte_stream = resp.bytes_stream();
        let mut line_buffer = String::new();
        let start_time = std::time::Instant::now();
        let mut first_token_time: Option<std::time::Instant> = None;
        let mut total_tokens = 0usize;
        let mut user_message_ids: std::collections::HashSet<String> = std::collections::HashSet::new();
        let mut reasoning_part_ids: std::collections::HashSet<String> = std::collections::HashSet::new();
        let mut plugin_load_started: Option<std::time::Instant> = None;

        eprintln!(
            "[DIAGNOSTIC] Assistant: Developer, Session: {}, Status: Started, StartTime: {:?}",
            target_session_id,
            std::time::SystemTime::now()
        );

        while let Some(chunk_res) = byte_stream.next().await {
            // Check cancellation
            if cancel_flag.load(Ordering::Relaxed) {
                let _ = self.abort_session(target_session_id).await;
                eprintln!(
                    "[DIAGNOSTIC] Assistant: Developer, Session: {}, Status: Cancelled, Duration: {:.2}s",
                    target_session_id,
                    start_time.elapsed().as_secs_f32()
                );
                let _ = channel.send(DeveloperStreamEvent::Status {
                    session_id: target_session_id.to_string(),
                    status: "cancelled".to_string(),
                });
                let _ = channel.send(DeveloperStreamEvent::Done {
                    session_id: target_session_id.to_string(),
                });
                break;
            }

            match chunk_res {
                Ok(bytes) => {
                    let chunk_str = String::from_utf8_lossy(&bytes);
                    line_buffer.push_str(&chunk_str);

                    while let Some(pos) = line_buffer.find('\n') {
                        let line = line_buffer[..pos].trim().to_string();
                        line_buffer = line_buffer[pos + 1..].to_string();

                        if line.starts_with("data: ") {
                            let json_str = line[6..].trim();
                            let parsed: serde_json::Value =
                                match serde_json::from_str(json_str) {
                                    Ok(v) => v,
                                    Err(_) => continue,
                                };
                            let event_obj = parsed.get("payload").unwrap_or(&parsed);
                            let event: RawOpenCodeEvent =
                                match serde_json::from_value(event_obj.clone()) {
                                    Ok(e) => e,
                                    Err(_) => continue,
                                };
                            match event.event_type.as_str() {
                                    "plugin.added" => {
                                        let started = plugin_load_started.get_or_insert_with(std::time::Instant::now);
                                        let status_msg = if started.elapsed() > std::time::Duration::from_secs(5) {
                                            "Loading OpenCode plugins (waiting on MCP/plugin init)..."
                                        } else {
                                            "Loading OpenCode plugins..."
                                        };
                                        let _ = channel.send(DeveloperStreamEvent::Status {
                                            session_id: target_session_id.to_string(),
                                            status: status_msg.to_string(),
                                        });
                                    }
                                    // Incremental token delivery in OpenCode 1.19.5
                                    "message.part.delta" => {
                                        if let Some(props) = event.properties.as_object() {
                                            let sid = props.get("sessionID").and_then(|s| s.as_str()).unwrap_or("");
                                            let mid = props.get("messageID").and_then(|s| s.as_str()).unwrap_or("");
                                            let pid = props.get("partID").and_then(|s| s.as_str()).unwrap_or("");
                                            let field = props.get("field").and_then(|s| s.as_str()).unwrap_or("");
                                            if sid == target_session_id && !user_message_ids.contains(mid) {
                                                if field == "reasoning" || reasoning_part_ids.contains(pid) {
                                                    let _ = channel.send(DeveloperStreamEvent::Status {
                                                        session_id: target_session_id.to_string(),
                                                        status: "Gemma 4 is thinking...".to_string(),
                                                    });
                                                } else if let Some(delta) = props.get("delta").and_then(|d| d.as_str()) {
                                                    if first_token_time.is_none() {
                                                        first_token_time = Some(std::time::Instant::now());
                                                        eprintln!(
                                                            "[DIAGNOSTIC] Assistant: Developer, Session: {}, TimeToFirstToken: {:.2}s",
                                                            target_session_id,
                                                            start_time.elapsed().as_secs_f32()
                                                        );
                                                    }
                                                    total_tokens += 1;
                                                    let _ = channel.send(DeveloperStreamEvent::TextDelta {
                                                        session_id: target_session_id.to_string(),
                                                        delta: delta.to_string(),
                                                    });
                                                }
                                            }
                                        }
                                    }
                                    "message.part.updated" => {
                                        if let Some(props) = event.properties.as_object() {
                                            let sid = props.get("sessionID").and_then(|s| s.as_str()).unwrap_or("");
                                            if sid == target_session_id {
                                                if let Some(part_val) = props.get("part") {
                                                    let part_msg_id = part_val
                                                        .get("messageID")
                                                        .and_then(|v| v.as_str())
                                                        .unwrap_or("");
                                                    if user_message_ids.contains(part_msg_id) {
                                                        continue;
                                                    }
                                                    if let Ok(part) = serde_json::from_value::<MessagePart>(part_val.clone()) {
                                                        match part {
                                                            MessagePart::Text { text, .. } => {
                                                                let delta = props
                                                                    .get("delta")
                                                                    .and_then(|d| d.as_str())
                                                                    .unwrap_or(&text)
                                                                    .to_string();

                                                                if !delta.is_empty() {
                                                                    if first_token_time.is_none() {
                                                                        first_token_time = Some(std::time::Instant::now());
                                                                    }
                                                                    total_tokens += 1;
                                                                    let _ = channel.send(DeveloperStreamEvent::TextDelta {
                                                                        session_id: target_session_id.to_string(),
                                                                        delta,
                                                                    });
                                                                }
                                                            }
                                                            MessagePart::Reasoning { id, .. } => {
                                                                if !id.is_empty() {
                                                                    reasoning_part_ids.insert(id);
                                                                }
                                                                let _ = channel.send(DeveloperStreamEvent::Status {
                                                                    session_id: target_session_id.to_string(),
                                                                    status: "Gemma 4 is thinking...".to_string(),
                                                                });
                                                            }
                                                            MessagePart::Tool { tool, state, .. } => {
                                                                let status = state
                                                                    .get("status")
                                                                    .and_then(|s| s.as_str())
                                                                    .unwrap_or("running")
                                                                    .to_string();

                                                                let _ = channel.send(DeveloperStreamEvent::ToolActivity {
                                                                    session_id: target_session_id.to_string(),
                                                                    tool_name: tool,
                                                                    status,
                                                                    details: Some(state),
                                                                });
                                                            }
                                                            MessagePart::Other => {}
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                    "permission.updated" | "permission.asked" => {
                                        if let Ok(perm) =
                                            serde_json::from_value::<PermissionRequest>(event.properties.clone())
                                        {
                                            if perm.session_id == target_session_id {
                                                let _ = channel.send(DeveloperStreamEvent::PermissionRequested {
                                                    session_id: target_session_id.to_string(),
                                                    permission: perm,
                                                });
                                            }
                                        }
                                    }
                                    // Authoritative completion event in OpenCode 1.19.5
                                    "question.asked" => {
                                        let _ = channel.send(DeveloperStreamEvent::Status {
                                            session_id: target_session_id.to_string(),
                                            status: "OpenCode is asking a question...".to_string(),
                                        });
                                    }
                                    "session.idle" => {
                                        let sid = event
                                            .properties
                                            .get("sessionID")
                                            .and_then(|s| s.as_str())
                                            .unwrap_or(target_session_id);

                                        if sid == target_session_id {
                                            eprintln!(
                                                "[DIAGNOSTIC] Assistant: Developer, Session: {}, Status: Completed (session.idle), Duration: {:.2}s, TotalTokens: {}",
                                                target_session_id,
                                                start_time.elapsed().as_secs_f32(),
                                                total_tokens
                                            );
                                            let _ = channel.send(DeveloperStreamEvent::Done {
                                                session_id: target_session_id.to_string(),
                                            });
                                            return Ok(());
                                        }
                                    }
                                    "session.status" => {
                                        let status_val = if let Some(s_obj) = event.properties.get("status").and_then(|s| s.as_object()) {
                                            s_obj.get("type").and_then(|t| t.as_str()).unwrap_or("")
                                        } else {
                                            event.properties.get("status").and_then(|s| s.as_str()).unwrap_or("")
                                        };

                                        let sid = event
                                            .properties
                                            .get("sessionID")
                                            .and_then(|s| s.as_str())
                                            .unwrap_or(target_session_id);

                                        if sid == target_session_id {
                                            let friendly_status = if status_val == "busy" {
                                                "Analyzing workspace...".to_string()
                                            } else {
                                                status_val.to_string()
                                            };
                                            let _ = channel.send(DeveloperStreamEvent::Status {
                                                session_id: target_session_id.to_string(),
                                                status: friendly_status,
                                            });

                                            if status_val == "idle" {
                                                eprintln!(
                                                    "[DIAGNOSTIC] Assistant: Developer, Session: {}, Status: Completed (session.status idle), Duration: {:.2}s, TotalTokens: {}",
                                                    target_session_id,
                                                    start_time.elapsed().as_secs_f32(),
                                                    total_tokens
                                                );
                                                let _ = channel.send(DeveloperStreamEvent::Done {
                                                    session_id: target_session_id.to_string(),
                                                });
                                                return Ok(());
                                            }
                                        }
                                    }
                                    "message.updated" => {
                                        if let Some(info) = event.properties.get("info") {
                                            let sid = event.properties.get("sessionID").and_then(|s| s.as_str()).unwrap_or(target_session_id);
                                            let role = info.get("role").and_then(|r| r.as_str()).unwrap_or("");
                                            if sid == target_session_id && role == "user" {
                                                if let Some(mid) = info.get("id").and_then(|v| v.as_str()) {
                                                    user_message_ids.insert(mid.to_string());
                                                }
                                            }
                                            let finish = info.get("finish").and_then(|f| f.as_str()).unwrap_or("");
                                            let is_completed = info.get("time").and_then(|t| t.get("completed")).is_some();

                                            if sid == target_session_id && role == "assistant" && (finish == "stop" || is_completed) {
                                                let _ = channel.send(DeveloperStreamEvent::Status {
                                                    session_id: target_session_id.to_string(),
                                                    status: "completed".to_string(),
                                                });
                                            }
                                        }
                                    }
                                    "session.error" => {
                                        let sid = event
                                            .properties
                                            .get("sessionID")
                                            .and_then(|s| s.as_str())
                                            .unwrap_or(target_session_id);

                                        if sid == target_session_id {
                                            let err_msg = event
                                                .properties
                                                .get("error")
                                                .and_then(|e| e.get("message"))
                                                .and_then(|m| m.as_str())
                                                .unwrap_or("OpenCode session error");

                                            eprintln!(
                                                "[DIAGNOSTIC] Assistant: Developer, Session: {}, Status: Error ({}), Duration: {:.2}s",
                                                target_session_id,
                                                err_msg,
                                                start_time.elapsed().as_secs_f32()
                                            );

                                            let _ = channel.send(DeveloperStreamEvent::Error {
                                                session_id: target_session_id.to_string(),
                                                message: err_msg.to_string(),
                                            });
                                            let _ = channel.send(DeveloperStreamEvent::Done {
                                                session_id: target_session_id.to_string(),
                                            });
                                            return Ok(());
                                        }
                                    }
                                    _ => {}
                                }
                            }
                        }
                }
                Err(e) => {
                    let err = format!("SSE stream error: {}", e);
                    eprintln!(
                        "[DIAGNOSTIC] Assistant: Developer, Session: {}, Status: StreamDisconnected ({}), Duration: {:.2}s",
                        target_session_id,
                        err,
                        start_time.elapsed().as_secs_f32()
                    );
                    let _ = channel.send(DeveloperStreamEvent::Error {
                        session_id: target_session_id.to_string(),
                        message: err.clone(),
                    });
                    let _ = channel.send(DeveloperStreamEvent::Done {
                        session_id: target_session_id.to_string(),
                    });
                    return Err(err);
                }
            }
        }

        eprintln!(
            "[DIAGNOSTIC] Assistant: Developer, Session: {}, Status: FinishedStream, Duration: {:.2}s, TotalTokens: {}",
            target_session_id,
            start_time.elapsed().as_secs_f32(),
            total_tokens
        );

        let _ = channel.send(DeveloperStreamEvent::Done {
            session_id: target_session_id.to_string(),
        });
        Ok(())
    }

}

/// Helper function to URL-encode directory parameter
fn urlencoding_encode(s: &str) -> String {
    let mut encoded = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b'.' || b == b'~' {
            encoded.push(b as char);
        } else {
            encoded.push_str(&format!("%{:02X}", b));
        }
    }
    encoded
}

fn extract_provider_models(
    provider_val: &serde_json::Value,
    fallback_pid: Option<&str>,
    out: &mut Vec<DiscoveredOpenCodeModel>,
) {
    let pid = provider_val
        .get("id")
        .and_then(|v| v.as_str())
        .or(fallback_pid)
        .unwrap_or("unknown")
        .to_string();
    let pname = provider_val
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or(&pid)
        .to_string();
    let is_local = pid.eq_ignore_ascii_case("ollama")
        || pname.to_lowercase().contains("ollama")
        || pname.to_lowercase().contains("local");

    if let Some(models_obj) = provider_val.get("models").and_then(|v| v.as_object()) {
        for (mid_key, m_val) in models_obj {
            let mid = m_val
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or(mid_key.as_str())
                .to_string();
            let mname = m_val
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or(&mid)
                .to_string();
            let full_id = format!("{}/{}", pid, mid);
            if !out.iter().any(|existing| existing.id == full_id) {
                out.push(DiscoveredOpenCodeModel {
                    id: full_id,
                    provider_id: pid.clone(),
                    provider_name: pname.clone(),
                    model_id: mid,
                    name: mname,
                    is_local,
                });
            }
        }
    } else if let Some(models_arr) = provider_val.get("models").and_then(|v| v.as_array()) {
        for m_val in models_arr {
            if let Some(mid) = m_val.get("id").and_then(|v| v.as_str()) {
                let mname = m_val
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or(mid)
                    .to_string();
                let full_id = format!("{}/{}", pid, mid);
                if !out.iter().any(|existing| existing.id == full_id) {
                    out.push(DiscoveredOpenCodeModel {
                        id: full_id,
                        provider_id: pid.clone(),
                        provider_name: pname.clone(),
                        model_id: mid.to_string(),
                        name: mname,
                        is_local,
                    });
                }
            }
        }
    }
}

pub fn read_local_opencode_config_models() -> Vec<DiscoveredOpenCodeModel> {
    let mut out = Vec::new();
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_default();
    if home.is_empty() {
        return out;
    }
    let config_dir = std::path::PathBuf::from(home).join(".config").join("opencode");
    for filename in ["opencode.jsonc", "opencode.json"] {
        let path = config_dir.join(filename);
        let Ok(raw) = std::fs::read_to_string(&path) else {
            continue;
        };
        // Strip single-line // comments for JSONC support
        let cleaned: String = raw
            .lines()
            .filter(|line| !line.trim_start().starts_with("//"))
            .collect::<Vec<_>>()
            .join("\n");
        let Ok(val) = serde_json::from_str::<serde_json::Value>(&cleaned) else {
            continue;
        };
        if let Some(providers) = val.get("provider").and_then(|v| v.as_object()) {
            for (pid, p_val) in providers {
                extract_provider_models(p_val, Some(pid.as_str()), &mut out);
            }
        }
    }
    out
}

fn format_provider_display_name(pid: &str) -> String {
    match pid.to_lowercase().as_str() {
        "opencode" => "OpenCode".to_string(),
        "ollama" => "Ollama".to_string(),
        "google" => "Google".to_string(),
        "anthropic" => "Anthropic".to_string(),
        "openai" => "OpenAI".to_string(),
        "openrouter" => "OpenRouter".to_string(),
        "groq" => "Groq".to_string(),
        _ => {
            let mut chars = pid.chars();
            match chars.next() {
                None => "Unknown".to_string(),
                Some(c) => c.to_uppercase().collect::<String>() + chars.as_str(),
            }
        }
    }
}

fn format_model_display_name(model_id: &str) -> String {
    model_id
        .split(['-', '_'])
        .filter(|s| !s.is_empty())
        .map(|part| {
            let mut chars = part.chars();
            match chars.next() {
                None => String::new(),
                Some(c) => c.to_uppercase().collect::<String>() + chars.as_str(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Run `cmd /c opencode models` (on Windows) to discover all CLI-configured cloud & local models
pub fn list_opencode_cli_models() -> Vec<DiscoveredOpenCodeModel> {
    let mut out = Vec::new();
    let enriched_path = crate::opencode::OpenCodeManager::build_enriched_path();

    #[cfg(windows)]
    let output = {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        std::process::Command::new("cmd.exe")
            .args(["/c", "opencode", "models"])
            .env("PATH", &enriched_path)
            .creation_flags(CREATE_NO_WINDOW)
            .output()
    };

    #[cfg(not(windows))]
    let output = std::process::Command::new("opencode")
        .arg("models")
        .env("PATH", &enriched_path)
        .output();

    let Ok(out_res) = output else {
        return out;
    };
    if !out_res.status.success() {
        return out;
    }

    let text = String::from_utf8_lossy(&out_res.stdout);
    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty() || !line.contains('/') {
            continue;
        }
        let Some((pid, mid)) = line.split_once('/') else {
            continue;
        };
        let pid = pid.trim();
        let mid = mid.trim();
        if pid.is_empty() || mid.is_empty() {
            continue;
        }
        let full_id = format!("{}/{}", pid, mid);
        if out.iter().any(|existing: &DiscoveredOpenCodeModel| existing.id == full_id) {
            continue;
        }
        let is_local = pid.eq_ignore_ascii_case("ollama");
        out.push(DiscoveredOpenCodeModel {
            id: full_id,
            provider_id: pid.to_string(),
            provider_name: format_provider_display_name(pid),
            model_id: mid.to_string(),
            name: format_model_display_name(mid),
            is_local,
        });
    }

    out
}

/// Query local Ollama /api/tags endpoint for installed local models
pub async fn list_ollama_tags_models() -> Vec<DiscoveredOpenCodeModel> {
    let mut out = Vec::new();
    let Ok(client) = reqwest::Client::builder()
        .timeout(std::time::Duration::from_millis(1500))
        .build()
    else {
        return out;
    };

    let Ok(resp) = client.get("http://127.0.0.1:11434/api/tags").send().await else {
        return out;
    };
    if !resp.status().is_success() {
        return out;
    }
    let Ok(val) = resp.json::<serde_json::Value>().await else {
        return out;
    };

    if let Some(models) = val.get("models").and_then(|v| v.as_array()) {
        for m in models {
            if let Some(name) = m.get("name").and_then(|v| v.as_str()) {
                let full_id = format!("ollama/{}", name);
                if !out.iter().any(|existing: &DiscoveredOpenCodeModel| existing.id == full_id) {
                    out.push(DiscoveredOpenCodeModel {
                        id: full_id,
                        provider_id: "ollama".to_string(),
                        provider_name: "Ollama".to_string(),
                        model_id: name.to_string(),
                        name: name.to_string(),
                        is_local: true,
                    });
                }
            }
        }
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::opencode::OpenCodeManager;

    fn run_async<F: std::future::Future>(future: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(future)
    }

    #[test]
    fn test_permission_response_validation() {
        let client = OpenCodeClient::new("127.0.0.1", 4096, "dummy").unwrap();

        run_async(async {
            // Invalid responses must be rejected before any network call
            let invalid1 = client.respond_permission("ses_1", "perm_1", "auto_allow", None).await;
            assert!(invalid1.is_err(), "Must reject invalid response");
            assert!(invalid1.unwrap_err().contains("Invalid permission response"));

            let invalid2 = client.respond_permission("ses_1", "perm_1", "yes", None).await;
            assert!(invalid2.is_err());
        });
    }

    #[test]
    fn test_client_session_management_integration() {
        run_async(async {
            let manager = OpenCodeManager::default();
            let start_res = manager.ensure_started().await;
            assert!(start_res.is_ok(), "ensure_started failed: {:?}", start_res);

            let client = manager.get_client().expect("Failed to get authenticated client");

            // 1. Create a session
            let unique_title = format!("Phase C Test {}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis());
            let created = client.create_session(&unique_title, None).await.expect("Failed to create session");
            assert_eq!(created.title, unique_title);
            assert!(!created.id.is_empty());

            // 2. Get session by ID
            let fetched = client.get_session(&created.id).await.expect("Failed to get session");
            assert_eq!(fetched.id, created.id);
            assert_eq!(fetched.title, unique_title);

            // 3. List sessions
            let list = client.list_sessions(None).await.expect("Failed to list sessions");
            assert!(list.iter().any(|s| s.id == created.id), "Created session must be in list");

            // 4. Get messages (empty initially)
            let msgs = client.get_session_messages(&created.id).await.expect("Failed to get messages");
            assert_eq!(msgs.len(), 0, "New session should have 0 messages initially");

            // 5. Abort session (safe even if no prompt is running)
            let abort_res = client.abort_session(&created.id).await;
            assert!(abort_res.is_ok(), "Abort should succeed or return false/ok without crash");

            // Clean up
            manager.shutdown();
        });
    }
}

