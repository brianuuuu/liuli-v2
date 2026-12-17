import { MoreHorizontal } from "lucide-react";
import type { KnowledgeNote } from "../types/api";
import { formatDateTime } from "../utils/format";

const NOTE_GROUP_TONES = ["amber", "teal", "violet", "coral", "olive", "plum"] as const;

/** 按分组 id 稳定映射低饱和度色槽，避开 #标签 占用的品牌蓝，拖拽排序或改名不跳色。 */
function noteGroupTone(groupId?: number | null) {
  const count = NOTE_GROUP_TONES.length;
  const normalized = typeof groupId === "number" && Number.isFinite(groupId) ? Math.trunc(groupId) - 1 : 0;
  return NOTE_GROUP_TONES[((normalized % count) + count) % count];
}

type Props = {
  note: KnowledgeNote;
  onOpen: (id: number) => void;
  timestamp?: string | null;
  sourceLabel?: string;
};

export function NoteCard({ note, onOpen, timestamp = note.updated_at ?? note.created_at, sourceLabel }: Props) {
  return (
    <article className="note-card" data-return-id={note.id} onClick={() => onOpen(note.id)}>
      <p>{note.content}</p>
      <footer className="note-card-meta">
        <time dateTime={timestamp ?? undefined}>{formatDateTime(timestamp)}</time>
        {note.group ? (
          <span className="note-card-group" data-group-tone={noteGroupTone(note.group.id)}>
            {note.group.name}
          </span>
        ) : null}
        {sourceLabel ? <span className="note-card-source">{sourceLabel}</span> : null}
        {note.tags?.length ? <span className="note-card-tags">{note.tags.map((tag) => `#${tag.name}`).join(" ")}</span> : null}
        <MoreHorizontal size={20} aria-hidden="true" />
      </footer>
    </article>
  );
}
