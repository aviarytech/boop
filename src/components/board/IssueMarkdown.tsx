import { memo } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { webUrl } from "./boardModel";

// Activity can contain many bot replies. Typing in the composer shouldn't
// reparse the thread or fetch images embedded by other authors.
export const IssueMarkdown = memo(function IssueMarkdown({ text, compact = false }: { text: string; compact?: boolean }) {
  return (
    <div className={`prose ${compact
      ? "prose-sm prose-h1:text-lg prose-h2:text-base prose-h3:text-sm"
      : "prose-h1:text-xl prose-h2:text-lg prose-h3:text-base"} dark:prose-invert max-w-none overflow-x-auto text-inherit
      [overflow-wrap:anywhere] prose-a:text-[var(--boop-accent-deep)] [&_.task-list-item]:list-none
      prose-code:before:content-none prose-code:after:content-none`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        urlTransform={url => webUrl(url)?.href}
        skipHtml
        components={{
          a: ({ href, title, children }) => href
            ? <a href={href} title={title} target="_blank" rel="noopener noreferrer">{children}</a>
            : <>{children}</>,
          img: ({ alt }) => <>{alt}</>,
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});
