import {
  File,
  FileArchive,
  FileAudio,
  FileCode2,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
} from "lucide-react";

const IMAGE = new Set(["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "ico", "svg", "heic", "heif"]);
const VIDEO = new Set(["mp4", "m4v", "mov", "webm", "ogv", "avi", "mkv"]);
const AUDIO = new Set(["mp3", "wav", "ogg", "oga", "m4a", "flac", "aac", "opus"]);
const SHEET = new Set(["csv", "tsv", "xlsx", "xls"]);
const ARCHIVE = new Set(["zip", "tar", "gz", "tgz", "7z", "rar"]);
const CODE = new Set([
  "js", "mjs", "cjs", "jsx", "ts", "mts", "cts", "tsx", "py", "rb", "go", "rs", "java", "kt", "scala", "swift",
  "c", "h", "cc", "cpp", "hpp", "cs", "php", "sh", "bash", "zsh", "fish", "ps1", "css", "scss", "sass", "less",
  "html", "htm", "xml", "yaml", "yml", "toml", "json", "jsonc", "sql", "graphql", "gql", "proto", "lua", "dart",
]);

export function attachedExtension(name: string): string {
  const index = name.lastIndexOf(".");
  return index >= 0 ? name.slice(index + 1).toLowerCase() : "";
}

export function AttachedFileIcon({ name, size = 16 }: { name: string; size?: number }) {
  const ext = attachedExtension(name);
  if (IMAGE.has(ext)) return <FileImage size={size} />;
  if (VIDEO.has(ext)) return <FileVideo size={size} />;
  if (AUDIO.has(ext)) return <FileAudio size={size} />;
  if (SHEET.has(ext)) return <FileSpreadsheet size={size} />;
  if (ARCHIVE.has(ext)) return <FileArchive size={size} />;
  if (CODE.has(ext)) return <FileCode2 size={size} />;
  if (["md", "markdown", "mdx", "txt", "log", "pdf", "doc", "docx", "ppt", "pptx"].includes(ext)) {
    return <FileText size={size} />;
  }
  return <File size={size} />;
}
