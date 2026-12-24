import type { useCloseGuard } from "../hooks/useCloseGuard";
import type { useFolderNotes } from "../hooks/useFolderNotes";
import type { BoardItem, FolderNote } from "../lib/board";
import type { Review } from "../lib/review";
import { CloseConfirmDialog } from "./CloseConfirmDialog";
import { FolderBoard, type BoardTab, type PickSupersede } from "./FolderBoard";
import { MinutesDialog, type ExportMode } from "./MinutesDialog";
import type { NoteView } from "./NotesPanel";
import { ReviewDialog } from "./ReviewDialog";
import { ShortcutHelpDialog } from "./ShortcutHelpDialog";

interface Props {
  root: string;
  currentPath: string | null;
  views: NoteView[];
  session: string | null;
  folderNotes: ReturnType<typeof useFolderNotes>;
  pick: PickSupersede | undefined;
  onClosePick: () => void;
  boardOpen: boolean;
  boardTab: BoardTab;
  onBoardTab: (tab: BoardTab) => void;
  onCloseBoard: () => void;
  reviewOpen: boolean;
  onCloseReview: () => void;
  helpOpen: boolean;
  onCloseHelp: () => void;
  exportMode: ExportMode | null;
  onCloseExport: () => void;
  onJump: (item: FolderNote) => void;
  onSetDone: (item: BoardItem, done: boolean) => Promise<string | null>;
  onGradeCard: (item: FolderNote, review: Review) => Promise<string | null>;
  closeGuard: ReturnType<typeof useCloseGuard>;
}

/**
 * アプリ全体のモーダルダイアログ群（ボード・置き換え選択・復習・ショートカット一覧・書き出し・終了確認）。
 */
export function AppDialogs({
  root,
  currentPath,
  views,
  session,
  folderNotes,
  pick,
  onClosePick,
  boardOpen,
  boardTab,
  onBoardTab,
  onCloseBoard,
  reviewOpen,
  onCloseReview,
  helpOpen,
  onCloseHelp,
  exportMode,
  onCloseExport,
  onJump,
  onSetDone,
  onGradeCard,
  closeGuard,
}: Props) {
  const sharedBoardProps = {
    root,
    board: folderNotes.board,
    decisions: folderNotes.decisions,
    allNotes: folderNotes.allNotes,
    error: folderNotes.error,
    onJump,
    onSetDone,
  };

  return (
    <>
      {pick && <FolderBoard {...sharedBoardProps} tab="decisions" onTab={() => {}} onClose={onClosePick} pick={pick} />}

      {reviewOpen && (
        <ReviewDialog
          cards={folderNotes.cards}
          error={folderNotes.error}
          currentPath={currentPath}
          onGrade={onGradeCard}
          onJump={onJump}
          onClose={onCloseReview}
        />
      )}

      {boardOpen && <FolderBoard {...sharedBoardProps} tab={boardTab} onTab={onBoardTab} onClose={onCloseBoard} />}

      {helpOpen && <ShortcutHelpDialog onClose={onCloseHelp} />}

      {exportMode && currentPath && (
        <MinutesDialog root={root} docPath={currentPath} views={views} session={session} mode={exportMode} onClose={onCloseExport} />
      )}

      {closeGuard.pendingReasons && (
        <CloseConfirmDialog
          reasons={closeGuard.pendingReasons}
          onCancel={closeGuard.cancelClose}
          onConfirm={() => void closeGuard.confirmClose()}
        />
      )}
    </>
  );
}
