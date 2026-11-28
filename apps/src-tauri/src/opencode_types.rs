use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelConfig {
    #[serde(rename = "providerID")]
    pub provider_id: String,
    #[serde(rename = "modelID")]
    pub model_id: String,
}

impl Default for ModelConfig {
    fn default() -> Self {
        Self {
            provider_id: "ollama".to_string(),
            model_id: "gemma4:e2b".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiscoveredOpenCodeModel {
    pub id: String,
    pub provider_id: String,
    pub provider_name: String,
    pub model_id: String,
    pub name: String,
    pub is_local: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionTime {
    pub created: i64,
    pub updated: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OpenCodeSession {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub directory: String,
    #[serde(rename = "projectID", default)]
    pub project_id: String,
    #[serde(default)]
    pub version: String,
    pub time: SessionTime,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[allow(dead_code)]
pub struct SessionTokens {
    #[serde(default)]
    pub input: i64,
    #[serde(default)]
    pub output: i64,
    #[serde(default)]
    pub reasoning: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "role")]
#[allow(dead_code)]
pub enum MessageRole {
    #[serde(rename = "user")]
    User,
    #[serde(rename = "assistant")]
    Assistant,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[allow(dead_code)]
pub struct ToolPartState {
    pub status: Option<String>,
    pub input: Option<serde_json::Value>,
    pub output: Option<serde_json::Value>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum MessagePart {
    #[serde(rename = "text")]
    Text {
        #[serde(default)]
        id: String,
        text: String,
    },
    #[serde(rename = "reasoning")]
    Reasoning {
        #[serde(default)]
        id: String,
        #[serde(default)]
        text: String,
    },
    #[serde(rename = "tool")]
    Tool {
        #[serde(default)]
        id: String,
        #[serde(rename = "callID", default)]
        call_id: String,
        tool: String,
        #[serde(default)]
        state: serde_json::Value,
    },
    #[serde(other)]
    Other,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OpenCodeMessage {
    pub id: String,
    #[serde(rename = "sessionID", default)]
    pub session_id: String,
    pub role: String,
    #[serde(default)]
    pub parts: Vec<MessagePart>,
    #[serde(default)]
    pub time: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[allow(dead_code)]
pub struct PermissionMetadata {
    #[serde(flatten)]
    pub extra: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PermissionRequest {
    pub id: String,
    #[serde(rename = "type")]
    pub permission_type: String,
    #[serde(rename = "sessionID", default)]
    pub session_id: String,
    #[serde(rename = "messageID", default)]
    pub message_id: String,
    #[serde(rename = "callID", default)]
    pub call_id: Option<String>,
    pub title: String,
    #[serde(default)]
    pub pattern: Option<serde_json::Value>,
    #[serde(default)]
    pub metadata: serde_json::Value,
}

/// Raw event from OpenCode SSE stream: data: {"id":"...","type":"...","properties":{...}}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RawOpenCodeEvent {
    #[serde(default)]
    pub id: Option<String>,
    #[serde(rename = "type")]
    pub event_type: String,
    #[serde(default)]
    pub properties: serde_json::Value,
}

/// Stream event forwarded to React through Tauri Channel
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum DeveloperStreamEvent {
    #[serde(rename = "text_delta")]
    TextDelta {
        session_id: String,
        delta: String,
    },
    #[serde(rename = "tool_activity")]
    ToolActivity {
        session_id: String,
        tool_name: String,
        status: String,
        details: Option<serde_json::Value>,
    },
    #[serde(rename = "permission_requested")]
    PermissionRequested {
        session_id: String,
        permission: PermissionRequest,
    },
    #[serde(rename = "status")]
    Status {
        session_id: String,
        status: String, // "idle" | "busy" | "retry"
    },
    #[serde(rename = "error")]
    Error {
        session_id: String,
        message: String,
    },
    #[serde(rename = "done")]
    Done {
        session_id: String,
    },
}
