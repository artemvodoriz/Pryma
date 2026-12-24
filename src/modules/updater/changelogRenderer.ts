/**
 * Renders untrusted Markdown release notes safely into DOM nodes without innerHTML.
 * Supports headings, bullet/numbered lists, paragraphs, bold, inline code, and http(s) links.
 */
export function renderChangelogMarkdown(
  container: HTMLElement,
  markdown: string,
  onOpenUrl: (url: string) => void
): void {
  container.textContent = "";
  const normalized = markdown.replace(/\r\n/g, "\n").trim();
  if (!normalized) {
    const empty = document.createElement("p");
    empty.className = "pryma-changelog-p is-muted";
    empty.textContent = "No release notes provided for this version.";
    container.appendChild(empty);
    return;
  }

  const lines = normalized.split("\n");
  let activeList: HTMLUListElement | HTMLOListElement | null = null;
  let activeListTag: "ul" | "ol" | null = null;

  const flushList = () => {
    activeList = null;
    activeListTag = null;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flushList();
      continue;
    }

    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(line);
    if (headingMatch) {
      flushList();
      const level = headingMatch[1].length;
      const el = document.createElement(level <= 2 ? "h4" : "h5");
      el.className = level <= 2 ? "pryma-changelog-h" : "pryma-changelog-h-sub";
      appendInlineMarkdown(el, headingMatch[2], onOpenUrl);
      container.appendChild(el);
      continue;
    }

    const bulletMatch = /^[-*+]\s+(.+)$/.exec(line);
    if (bulletMatch) {
      if (activeListTag !== "ul" || !activeList) {
        activeList = document.createElement("ul");
        activeList.className = "pryma-changelog-list";
        activeListTag = "ul";
        container.appendChild(activeList);
      }
      const li = document.createElement("li");
      appendInlineMarkdown(li, bulletMatch[1], onOpenUrl);
      activeList.appendChild(li);
      continue;
    }

    const numberedMatch = /^\d+\.\s+(.+)$/.exec(line);
    if (numberedMatch) {
      if (activeListTag !== "ol" || !activeList) {
        activeList = document.createElement("ol");
        activeList.className = "pryma-changelog-list";
        activeListTag = "ol";
        container.appendChild(activeList);
      }
      const li = document.createElement("li");
      appendInlineMarkdown(li, numberedMatch[1], onOpenUrl);
      activeList.appendChild(li);
      continue;
    }

    flushList();
    const p = document.createElement("p");
    p.className = "pryma-changelog-p";
    appendInlineMarkdown(p, line, onOpenUrl);
    container.appendChild(p);
  }
}

function appendInlineMarkdown(
  parent: HTMLElement,
  text: string,
  onOpenUrl: (url: string) => void
): void {
  // Tokenize inline **bold**, `code`, and [label](url).
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parent.appendChild(
        document.createTextNode(text.slice(lastIndex, match.index))
      );
    }
    const token = match[0];
    if (token.startsWith("**") && token.endsWith("**")) {
      const strong = document.createElement("strong");
      strong.textContent = token.slice(2, -2);
      parent.appendChild(strong);
    } else if (token.startsWith("`") && token.endsWith("`")) {
      const code = document.createElement("code");
      code.className = "pryma-changelog-code";
      code.textContent = token.slice(1, -1);
      parent.appendChild(code);
    } else {
      const linkMatch = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(token);
      if (linkMatch) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "pryma-about-link pryma-changelog-link";
        btn.textContent = linkMatch[1];
        const url = linkMatch[2];
        btn.addEventListener("click", () => onOpenUrl(url));
        parent.appendChild(btn);
      } else {
        parent.appendChild(document.createTextNode(token));
      }
    }
    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < text.length) {
    parent.appendChild(document.createTextNode(text.slice(lastIndex)));
  }
}
