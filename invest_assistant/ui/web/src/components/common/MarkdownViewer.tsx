import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import "./MarkdownViewer.css";

type MarkdownViewerProps = {
  content: string;
};

/** 仅剥离文档顶部标准 YAML frontmatter，避免被无插件的 GFM 渲染成二级大标题。 */
function stripMarkdownFrontmatter(content: string): string {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n+|$)/);
  if (!match) return content;
  const lines = match[1].split(/\r?\n/).filter((line) => line.trim().length > 0);
  const isYamlBlock = lines.length > 0 && lines.every((line) => /^(?:[A-Za-z0-9_-]+\s*:|\s+\S)/.test(line));
  return isYamlBlock ? content.slice(match[0].length) : content;
}

export function MarkdownViewer({ content }: MarkdownViewerProps) {
  return (
    <div className="md-body">
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{stripMarkdownFrontmatter(content)}</ReactMarkdown>
    </div>
  );
}
