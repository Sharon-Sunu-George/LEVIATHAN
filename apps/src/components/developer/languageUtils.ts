export function detectMonacoLanguage(filePath: string): {
  id: string;
  label: string;
} {
  const name = filePath.split(/[/\\]/).pop()?.toLowerCase() ?? "";
  if (name === "dockerfile") return { id: "dockerfile", label: "Dockerfile" };
  if (name === "cargo.toml" || name.endsWith(".toml")) {
    return { id: "ini", label: "TOML" };
  }

  const ext = name.includes(".") ? name.split(".").pop() ?? "" : "";
  switch (ext) {
    case "ts":
      return { id: "typescript", label: "TypeScript" };
    case "tsx":
      return { id: "typescript", label: "TypeScript React" };
    case "js":
    case "mjs":
    case "cjs":
      return { id: "javascript", label: "JavaScript" };
    case "jsx":
      return { id: "javascript", label: "JavaScript React" };
    case "rs":
      return { id: "rust", label: "Rust" };
    case "py":
      return { id: "python", label: "Python" };
    case "json":
    case "jsonc":
      return { id: "json", label: "JSON" };
    case "md":
    case "mdx":
      return { id: "markdown", label: "Markdown" };
    case "css":
      return { id: "css", label: "CSS" };
    case "scss":
      return { id: "scss", label: "SCSS" };
    case "html":
      return { id: "html", label: "HTML" };
    case "yaml":
    case "yml":
      return { id: "yaml", label: "YAML" };
    case "sh":
    case "bash":
      return { id: "shell", label: "Shell" };
    case "ps1":
      return { id: "powershell", label: "PowerShell" };
    case "sql":
      return { id: "sql", label: "SQL" };
    case "xml":
    case "svg":
      return { id: "xml", label: "XML" };
    default:
      return { id: "plaintext", label: "Plain Text" };
  }
}

export function getExtensionBadgeColor(ext: string | null): string {
  switch (ext?.toLowerCase()) {
    case "ts":
    case "tsx":
      return "text-sky-400";
    case "js":
    case "jsx":
      return "text-amber-400";
    case "rs":
      return "text-orange-400";
    case "py":
      return "text-emerald-400";
    case "json":
    case "jsonc":
      return "text-yellow-300";
    case "md":
      return "text-zinc-300";
    case "css":
    case "scss":
      return "text-indigo-400";
    default:
      return "text-zinc-400";
  }
}
