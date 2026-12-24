import { invoke, Channel } from "@tauri-apps/api/core";

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  timestamp: number;
  sequence?: number;
}

export interface HealthStatus {
  healthy: boolean;
  status?: string;
  service?: string;
  version?: string;
  error?: string;
}

export interface ChatChunkEvent {
  delta: string;
  done: boolean;
  error?: string;
}

export interface ConversationSummary {
  id: string;
  title: string;
  model: string;
  mode: string;
  created_at: number;
  updated_at: number;
}

export interface ConversationMessage {
  id: string;
  conversation_id: string;
  sequence: number;
  role: string;
  content: string;
  created_at: number;
}

export async function checkBrainHealth(): Promise<HealthStatus> {
  return await invoke<HealthStatus>("check_brain_health");
}

export async function streamChatMessage(
  model: string,
  messages: Array<{ role: string; content: string }>,
  requestId: string,
  onChunk: (chunk: ChatChunkEvent) => void,
  conversationId?: string,
  userMessageId?: string
): Promise<void> {
  const channel = new Channel<ChatChunkEvent>();
  channel.onmessage = onChunk;

  await invoke("send_chat_message", {
    payload: {
      model,
      messages,
      temperature: 0.7,
      request_id: requestId,
      conversation_id: conversationId || null,
      user_message_id: userMessageId || null,
    },
    onEvent: channel,
  });
}

export async function cancelChatMessage(requestId: string): Promise<boolean> {
  return await invoke<boolean>("cancel_chat", { requestId });
}

export async function listConversations(mode: string = "personal"): Promise<ConversationSummary[]> {
  return await invoke<ConversationSummary[]>("list_conversations", { mode });
}

export async function createConversation(
  title: string,
  model: string,
  mode: string = "personal"
): Promise<ConversationSummary> {
  return await invoke<ConversationSummary>("create_conversation", {
    title,
    model,
    mode,
  });
}

export async function getConversationMessages(
  conversationId: string,
  mode: string = "personal"
): Promise<ConversationMessage[]> {
  return await invoke<ConversationMessage[]>("get_conversation_messages", {
    conversationId,
    mode,
  });
}

export async function renameConversation(
  conversationId: string,
  title: string
): Promise<ConversationSummary> {
  return await invoke<ConversationSummary>("rename_conversation", {
    conversationId,
    title,
  });
}

export async function deleteConversation(conversationId: string): Promise<boolean> {
  return await invoke<boolean>("delete_conversation", {
    conversationId,
  });
}

// -------------------------------------------------------------
// OpenCode Developer Assistant Types & Native Invocation Bridge
// -------------------------------------------------------------

export interface OpenCodeHealthStatus {
  healthy: boolean;
  hostname: string;
  port: number;
  managed: boolean;
  error?: string;
}

export interface OpenCodeModelConfig {
  providerID: string;
  modelID: string;
}

export interface DiscoveredOpenCodeModel {
  id: string;
  provider_id: string;
  provider_name: string;
  model_id: string;
  name: string;
  is_local: boolean;
}

export interface OpenCodeSession {
  id: string;
  title: string;
  directory: string;
  projectID: string;
  version: string;
  time: {
    created: number;
    updated: number;
  };
}

export interface OpenCodeTextPart {
  type: "text";
  id?: string;
  text: string;
}

export interface OpenCodeToolPart {
  type: "tool";
  id?: string;
  callID?: string;
  tool: string;
  state?: {
    status?: string;
    input?: unknown;
    output?: unknown;
    error?: string;
  };
}

export type OpenCodePart = OpenCodeTextPart | OpenCodeToolPart | { type: string };

export interface OpenCodeMessage {
  id: string;
  sessionID: string;
  role: "user" | "assistant";
  parts: OpenCodePart[];
  time?: unknown;
}

export interface PermissionRequest {
  id: string;
  type: string;
  sessionID: string;
  messageID: string;
  callID?: string;
  title: string;
  pattern?: unknown;
  metadata?: unknown;
}

export type DeveloperStreamEvent =
  | { type: "text_delta"; session_id: string; delta: string }
  | { type: "tool_activity"; session_id: string; tool_name: string; status: string; details?: unknown }
  | { type: "permission_requested"; session_id: string; permission: PermissionRequest }
  | { type: "status"; session_id: string; status: string }
  | { type: "error"; session_id: string; message: string }
  | { type: "done"; session_id: string };

export async function checkOpenCodeHealth(): Promise<OpenCodeHealthStatus> {
  return await invoke<OpenCodeHealthStatus>("check_opencode_health");
}

export async function ensureOpenCodeStarted(): Promise<OpenCodeHealthStatus> {
  return await invoke<OpenCodeHealthStatus>("ensure_opencode_started");
}

export async function stopOpenCode(): Promise<boolean> {
  return await invoke<boolean>("stop_opencode");
}

export async function selectProjectDirectory(): Promise<string | null> {
  return await invoke<string | null>("select_project_directory");
}

export async function listOpenCodeModels(): Promise<DiscoveredOpenCodeModel[]> {
  return await invoke<DiscoveredOpenCodeModel[]>("list_opencode_models");
}

export async function listOllamaInstalledModels(): Promise<string[]> {
  return await invoke<string[]>("list_ollama_installed_models");
}

export async function getOpenCodeRecentLogs(): Promise<string[]> {
  return await invoke<string[]>("get_opencode_recent_logs");
}

export async function listDeveloperSessions(directory?: string): Promise<OpenCodeSession[]> {
  return await invoke<OpenCodeSession[]>("list_developer_sessions", {
    directory: directory || null,
  });
}

export async function createDeveloperSession(
  title: string,
  directory?: string
): Promise<OpenCodeSession> {
  return await invoke<OpenCodeSession>("create_developer_session", {
    title,
    directory: directory || null,
  });
}

export async function getDeveloperSession(sessionId: string): Promise<OpenCodeSession> {
  return await invoke<OpenCodeSession>("get_developer_session", {
    sessionId,
  });
}

export async function getDeveloperSessionMessages(
  sessionId: string
): Promise<OpenCodeMessage[]> {
  return await invoke<OpenCodeMessage[]>("get_developer_session_messages", {
    sessionId,
  });
}

export async function streamDeveloperPrompt(
  sessionId: string,
  prompt: string,
  onEvent: (event: DeveloperStreamEvent) => void,
  model?: OpenCodeModelConfig,
  directory?: string
): Promise<void> {
  const channel = new Channel<DeveloperStreamEvent>();
  channel.onmessage = onEvent;

  await invoke("send_developer_prompt", {
    sessionId,
    prompt,
    model: model || null,
    directory: directory || null,
    onEvent: channel,
  });
}

export async function cancelDeveloperPrompt(sessionId: string): Promise<boolean> {
  return await invoke<boolean>("cancel_developer_prompt", {
    sessionId,
  });
}

export async function respondDeveloperPermission(
  sessionId: string,
  permissionId: string,
  response: "once" | "always" | "reject",
  directory?: string
): Promise<boolean> {
  return await invoke<boolean>("respond_developer_permission", {
    sessionId,
    permissionId,
    response,
    directory: directory || null,
  });
}

// -------------------------------------------------------------
// Workspace Filesystem Bridge (Phase 1 Monaco IDE)
// -------------------------------------------------------------

export interface FileNode {
  name: string;
  path: string;
  is_dir: boolean;
  extension: string | null;
}

export async function readDirTree(
  workspaceRoot: string,
  dirPath: string
): Promise<FileNode[]> {
  return await invoke<FileNode[]>("read_dir_tree", {
    workspaceRoot,
    dirPath,
  });
}

export async function readFileContent(
  workspaceRoot: string,
  filePath: string
): Promise<string> {
  return await invoke<string>("read_file_content", {
    workspaceRoot,
    filePath,
  });
}

export async function writeFileContent(
  workspaceRoot: string,
  filePath: string,
  content: string
): Promise<void> {
  return await invoke<void>("write_file_content", {
    workspaceRoot,
    filePath,
    content,
  });
}

export async function createFsEntry(
  workspaceRoot: string,
  targetPath: string,
  isDir: boolean
): Promise<void> {
  return await invoke<void>("create_fs_entry", {
    workspaceRoot,
    targetPath,
    isDir,
  });
}

export async function renameFsEntry(
  workspaceRoot: string,
  oldPath: string,
  newPath: string
): Promise<void> {
  return await invoke<void>("rename_fs_entry", {
    workspaceRoot,
    oldPath,
    newPath,
  });
}

export async function deleteFsEntry(
  workspaceRoot: string,
  targetPath: string
): Promise<void> {
  return await invoke<void>("delete_fs_entry", {
    workspaceRoot,
    targetPath,
  });
}

// -------------------------------------------------------------
// Interactive PTY Terminal Bridge (Phase 2)
// -------------------------------------------------------------

export async function spawnTerminalSession(
  sessionId: string,
  cwd: string,
  cols: number,
  rows: number
): Promise<void> {
  return await invoke<void>("spawn_terminal_session", {
    sessionId,
    cwd,
    cols,
    rows,
  });
}

export async function writeTerminalInput(
  sessionId: string,
  data: string
): Promise<void> {
  return await invoke<void>("write_terminal_input", {
    sessionId,
    data,
  });
}

export async function resizeTerminalSession(
  sessionId: string,
  cols: number,
  rows: number
): Promise<void> {
  return await invoke<void>("resize_terminal_session", {
    sessionId,
    cols,
    rows,
  });
}

export async function killTerminalSession(sessionId: string): Promise<void> {
  return await invoke<void>("kill_terminal_session", {
    sessionId,
  });
}

// -------------------------------------------------------------
// Hermes Gateway Phase 1 Bridge (Health, Models, Optional Start)
// -------------------------------------------------------------

export interface HermesHealthStatus {
  available: boolean;
  configured: boolean;
  reachable: boolean;
  authenticated: boolean;
  hostname: string;
  port: number;
  version?: string | null;
  gateway_state?: string | null;
  readiness_status?: string | null;
  active_runs: number;
  active_agents: number;
  capabilities: Record<string, unknown>;
  error_code?: string | null;
  error?: string | null;
}

export interface HermesModelItem {
  id: string;
  provider: string;
  label: string;
  is_local: boolean;
  cost_tier: "local" | "cloud_unverified_free" | "cloud_metered" | "unknown" | string;
  supports_tools?: boolean | null;
  tool_calling_warning?: string | null;
  verified_reachable?: boolean | null;
}

export interface HermesProviderItem {
  id: string;
  name: string;
  configured: boolean;
  is_current: boolean;
  models: HermesModelItem[];
}

export interface HermesModelsResponse {
  default_provider?: string | null;
  default_model?: string | null;
  verified: boolean;
  providers: HermesProviderItem[];
}

export async function checkHermesHealth(): Promise<HermesHealthStatus> {
  return await invoke<HermesHealthStatus>("check_hermes_health");
}

export async function listHermesModels(
  refresh: boolean = false,
  verify: boolean = false
): Promise<HermesModelsResponse> {
  return await invoke<HermesModelsResponse>("list_hermes_models", {
    refresh,
    verify,
  });
}

export async function startHermesGateway(): Promise<HermesHealthStatus> {
  return await invoke<HermesHealthStatus>("start_hermes_gateway");
}

// -------------------------------------------------------------
// FreeLLMAPI Provider Bridge (DPAPI-backed via FastAPI Brain)
// -------------------------------------------------------------

export interface FreeLLMAPIModelItem {
  id: string;
  name: string;
  context_window?: number | null;
  available: boolean;
  unavailable_reason?: string | null;
  execution_status?: string | null;
  supports_tools: boolean;
  supports_stream: boolean;
  supports_reasoning: boolean;
  supported_parameters: string[];
}

export interface FreeLLMAPIModelsResponse {
  available: boolean;
  configured: boolean;
  base_url: string;
  models: FreeLLMAPIModelItem[];
  error?: string | null;
}

export async function listFreeLLMAPIModels(
  availableOnly: boolean = true
): Promise<FreeLLMAPIModelsResponse> {
  return await invoke<FreeLLMAPIModelsResponse>("list_freellmapi_models", {
    availableOnly,
  });
}

