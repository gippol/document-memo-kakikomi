import { useMemo, useState } from "react";
import type { DocEntry } from "../lib/api";

interface TreeNode {
  name: string;
  path: string;
  doc?: DocEntry;
  children: TreeNode[];
}

function fold(s: string): string {
  return s.normalize("NFKC").toLowerCase();
}

/** ファイルパス検索（空白区切り AND・大小文字と全半角を無視）と「ノートありのみ」で資料一覧を絞り込む */
export function filterDocs(docs: DocEntry[], query: string, onlyWithNotes: boolean): DocEntry[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  return docs.filter((d) => {
    if (onlyWithNotes && !d.hasNotes) return false;
    if (words.length === 0) return true;
    const p = fold(d.path);
    return words.every((w) => p.includes(w));
  });
}

function buildTree(docs: DocEntry[]): TreeNode {
  const root: TreeNode = { name: "", path: "", children: [] };
  for (const d of docs) {
    const parts = d.path.split("/");
    let cur = root;
    parts.forEach((part, i) => {
      const path = parts.slice(0, i + 1).join("/");
      const isDir = i < parts.length - 1;
      let child = cur.children.find((c) => c.name === part && !c.doc === isDir);
      if (!child) {
        child = { name: part, path, children: [] };
        if (i === parts.length - 1) child.doc = d;
        cur.children.push(child);
      }
      cur = child;
    });
  }
  const sort = (n: TreeNode) => {
    n.children.sort((a, b) => (!!a.doc === !!b.doc ? a.name.localeCompare(b.name, "ja") : a.doc ? 1 : -1));
    n.children.forEach(sort);
  };
  sort(root);
  return root;
}

interface Props {
  docs: DocEntry[];
  current: string | null;
  onOpen(path: string): void;
}

export function FileTree({ docs, current, onOpen }: Props) {
  const [query, setQuery] = useState("");
  const [onlyWithNotes, setOnlyWithNotes] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  /** フィルタ中にユーザーが手動で閉じたフォルダ（検索語・トグルを変えると自動で空に戻り全展開する） */
  const [filterCollapsed, setFilterCollapsed] = useState<Set<string>>(new Set());

  const withNotesCount = useMemo(() => docs.filter((d) => d.hasNotes).length, [docs]);
  const filtered = useMemo(() => filterDocs(docs, query, onlyWithNotes), [docs, query, onlyWithNotes]);
  const tree = useMemo(() => buildTree(filtered), [filtered]);
  const filtering = query.trim().length > 0 || onlyWithNotes;
  const activeCollapsed = filtering ? filterCollapsed : collapsed;

  const updateQuery = (next: string) => {
    setQuery(next);
    setFilterCollapsed(new Set());
  };

  const toggleOnlyWithNotes = () => {
    setOnlyWithNotes((v) => !v);
    setFilterCollapsed(new Set());
  };

  const toggle = (p: string) => {
    const setter = filtering ? setFilterCollapsed : setCollapsed;
    setter((s) => {
      const n = new Set(s);
      if (n.has(p)) n.delete(p);
      else n.add(p);
      return n;
    });
  };

  const render = (node: TreeNode, depth: number) =>
    node.children.map((c) =>
      c.doc ? (
        <button
          key={c.path}
          type="button"
          onClick={() => onOpen(c.path)}
          className={`flex w-full gap-[1ch] truncate px-1 text-left ${
            current === c.path ? "bg-fg text-bg" : "text-fg hover:bg-hl"
          }`}
          style={{ paddingLeft: `${1 + depth * 2}ch` }}
          title={c.path}
        >
          <span className="truncate">{c.name}</span>
          {c.doc.hasNotes && (
            <span className={`ml-auto shrink-0 font-bold ${current === c.path ? "" : "text-accent"}`} title="ノートあり">
              *
            </span>
          )}
        </button>
      ) : (
        <div key={c.path}>
          <button
            type="button"
            onClick={() => toggle(c.path)}
            aria-expanded={!activeCollapsed.has(c.path)}
            className="flex w-full gap-[1ch] truncate px-1 text-left text-dim hover:bg-hl"
            style={{ paddingLeft: `${1 + depth * 2}ch` }}
          >
            <span>{activeCollapsed.has(c.path) ? "+" : "-"}</span>
            <span className="truncate">{c.name}/</span>
          </button>
          {!activeCollapsed.has(c.path) && render(c, depth + 1)}
        </div>
      ),
    );

  if (docs.length === 0) {
    return <p className="p-2 text-dim">-- 資料ファイル (.md / .docx / .xlsx / .pptx / .pdf) なし --</p>;
  }

  return (
    <div>
      <div className="sticky top-0 z-10 space-y-1 border-b border-line bg-panel px-1.5 py-1.5">
        <div className="flex items-center gap-1">
          <input
            value={query}
            onChange={(e) => updateQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Escape" && query) {
                e.preventDefault();
                e.stopPropagation();
                updateQuery("");
              }
            }}
            placeholder="ファイル名で絞込"
            aria-label="ファイル名で絞り込み"
            className="min-w-0 flex-1 border border-dim bg-bg px-1 text-bright caret-bright outline-none placeholder:text-dim focus:border-fg"
          />
          {query && (
            <button
              type="button"
              onClick={() => updateQuery("")}
              className="btn shrink-0"
              title="絞り込みを解除 (Esc)"
              aria-label="ファイル絞り込みを解除"
            >
              x
            </button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={toggleOnlyWithNotes}
            aria-pressed={onlyWithNotes}
            className={`btn ${onlyWithNotes ? "on" : ""}`}
            title="ノートが付いている資料だけを表示します"
          >
            <span className={onlyWithNotes ? "" : "text-accent"}>*</span> ノートあり {withNotesCount}
          </button>
          {filtering && (
            <span className="ml-auto text-xs text-dim">
              {filtered.length}/{docs.length}
            </span>
          )}
        </div>
      </div>

      {filtered.length === 0 ? (
        <p className="p-2 text-dim">-- 該当する資料なし --</p>
      ) : (
        <nav aria-label="資料一覧" className="py-1">
          {render(tree, 0)}
        </nav>
      )}
    </div>
  );
}
