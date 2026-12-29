/**
 * @file Modal dialog for editing audio metadata tags (title, artist, composer, album, year, genre,
 * comment) plus file-picker embedding for front cover art and `.lrc` / `.txt` lyrics via `lofty`.
 */
import { useEffect, useRef, useState } from "react";
import { backend, pickImageDialog, pickLyricsDialog, toAssetUrl } from "../lib/tauri";
import { t, type Lang } from "../theme/i18n";
import { IconClose, IconDiscPlaceholder, IconImage, IconLyrics, IconTrash } from "../theme/icons";
import type { Track, TrackTagUpdate } from "../types/player";

interface TagEditorModalProps {
  track: Track;
  lang: Lang;
  trackTags: string[];
  allLibraryTags: string[];
  onAddTag: (trackId: string, tag: string) => void;
  onRemoveTag: (trackId: string, tag: string) => void;
  onSave: (trackId: string, update: TrackTagUpdate) => Promise<{ ok: boolean; error?: string }>;
  onClose: () => void;
}

function parsePositiveInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function TagEditorModal({
  track,
  lang,
  trackTags,
  allLibraryTags,
  onAddTag,
  onRemoveTag,
  onSave,
  onClose,
}: TagEditorModalProps) {
  const [title, setTitle] = useState(track.title);
  const [artist, setArtist] = useState(track.artist);
  const [composer, setComposer] = useState("");
  const [album, setAlbum] = useState(track.album);
  const [year, setYear] = useState(track.year ? String(track.year) : "");
  const [comment, setComment] = useState("");
  const [tagDraft, setTagDraft] = useState("");
  const [tagDropdownOpen, setTagDropdownOpen] = useState(false);
  const tagInputRef = useRef<HTMLInputElement>(null);
  const [hasEmbeddedLyrics, setHasEmbeddedLyrics] = useState(false);
  // undefined = untouched, "" = remove embedded lyrics, string = new .lrc/.txt file path to embed
  const [lyricsFilePath, setLyricsFilePath] = useState<string | undefined>(undefined);
  const [coverPreviewUrl, setCoverPreviewUrl] = useState<string | undefined>(track.coverUrl);
  const [hasEmbeddedCover, setHasEmbeddedCover] = useState(false);
  // undefined = untouched, "" = remove embedded front cover, string = new image path to embed
  const [coverImagePath, setCoverImagePath] = useState<string | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const dirtyFieldsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    titleInputRef.current?.focus();
    titleInputRef.current?.select();
  }, []);

  useEffect(() => {
    let cancelled = false;
    void backend.readTrackTags(track.path).then((detail) => {
      if (cancelled || !detail) return;
      const dirty = dirtyFieldsRef.current;
      if (!dirty.has("title") && detail.title) setTitle(detail.title);
      if (!dirty.has("artist") && detail.artist) setArtist(detail.artist);
      if (!dirty.has("composer")) setComposer(detail.composer);
      if (!dirty.has("album") && detail.album) setAlbum(detail.album);
      if (!dirty.has("year")) setYear(detail.year ? String(detail.year) : "");
      if (!dirty.has("comment")) setComment(detail.comment);
      if (!dirty.has("lyrics")) setHasEmbeddedLyrics(detail.hasLyrics);
      if (!dirty.has("cover")) setHasEmbeddedCover(detail.hasEmbeddedCover);
    });
    return () => {
      cancelled = true;
    };
  }, [track.path]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saving) {
        e.preventDefault();
        e.stopPropagation();
        if (tagDropdownOpen) {
          setTagDropdownOpen(false);
          setTagDraft("");
          return;
        }
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose, saving, tagDropdownOpen]);

  const handleChooseCover = async () => {
    const picked = await pickImageDialog();
    if (!picked) return;
    const url = await toAssetUrl(picked);
    dirtyFieldsRef.current.add("cover");
    setCoverImagePath(picked);
    setCoverPreviewUrl(url);
    setHasEmbeddedCover(true);
  };

  const handleRemoveCover = () => {
    dirtyFieldsRef.current.add("cover");
    setCoverImagePath("");
    setCoverPreviewUrl(undefined);
    setHasEmbeddedCover(false);
  };

  const handleChooseLyrics = async () => {
    const picked = await pickLyricsDialog();
    if (!picked) return;
    dirtyFieldsRef.current.add("lyrics");
    setLyricsFilePath(picked);
    setHasEmbeddedLyrics(true);
  };

  const handleRemoveLyrics = () => {
    dirtyFieldsRef.current.add("lyrics");
    setLyricsFilePath("");
    setHasEmbeddedLyrics(false);
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    const parsedYear = parsePositiveInt(year);
    const res = await onSave(track.id, {
      title,
      artist,
      album,
      composer,
      year: parsedYear && parsedYear <= 9999 ? parsedYear : null,
      comment,
      lyricsFilePath: lyricsFilePath !== undefined ? lyricsFilePath : null,
      coverImagePath: coverImagePath !== undefined ? coverImagePath : null,
    });
    setSaving(false);
    if (res.ok) {
      onClose();
    } else {
      setError(res.error ?? t(lang, "toastTagsError"));
    }
  };

  const fileName = track.path.split(/[\\/]/).pop() ?? track.path;
  const specParts = [
    track.codec,
    track.bits ? `${track.bits}bit` : null,
    track.sampleRate ? `${Math.round(track.sampleRate / 100) / 10}kHz` : null,
    track.bitrate ? `${track.bitrate}kbps` : null,
  ].filter(Boolean);

  const lyricsLabel =
    lyricsFilePath && lyricsFilePath.length > 0
      ? lyricsFilePath.split(/[\\/]/).pop() ?? lyricsFilePath
      : hasEmbeddedLyrics
        ? t(lang, "tagLyricsPresent")
        : t(lang, "tagLyricsNone");

  return (
    <div
      className="tag-modal-backdrop"
      onMouseDown={() => {
        if (!saving) onClose();
      }}
    >
      <form
        className="tag-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t(lang, "tagEditTitle")}
        onMouseDown={(e) => e.stopPropagation()}
        onSubmit={(e) => void handleSubmit(e)}
      >
        <div className="tag-modal-head">
          <h3 className="tag-modal-title">{t(lang, "tagEditTitle")}</h3>
          <button
            type="button"
            className="icon-btn"
            style={{ width: 26, height: 26 }}
            disabled={saving}
            onClick={onClose}
            aria-label={t(lang, "tipClose")}
          >
            <IconClose size={12} />
          </button>
        </div>

        <div className="tag-modal-media">
          <div className="cover-thumb tag-modal-cover">
            {coverPreviewUrl ? (
              <img src={coverPreviewUrl} alt="" draggable={false} />
            ) : (
              <IconDiscPlaceholder size={28} />
            )}
          </div>
          <div className="tag-modal-media-info">
            <span className="tag-modal-filename" title={track.path}>
              {fileName}
            </span>
            {specParts.length > 0 && (
              <span className="tag-modal-spec">{specParts.join(" · ")}</span>
            )}
            <div className="tag-modal-cover-actions">
              <button
                type="button"
                className="tag-modal-chip-btn"
                disabled={saving}
                onClick={() => void handleChooseCover()}
              >
                <IconImage size={13} />
                {t(lang, "tagCoverChange")}
              </button>
              {hasEmbeddedCover && (
                <button
                  type="button"
                  className="tag-modal-chip-btn danger"
                  disabled={saving}
                  onClick={handleRemoveCover}
                >
                  <IconTrash size={12} />
                  {t(lang, "tagCoverRemove")}
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="tag-modal-fields scroll-area">
          <label className="tag-field">
            <span className="tag-field-label">{t(lang, "tagFieldTitle")}</span>
            <input
              ref={titleInputRef}
              className="tag-field-input"
              value={title}
              disabled={saving}
              onChange={(e) => {
                dirtyFieldsRef.current.add("title");
                setTitle(e.target.value);
              }}
            />
          </label>

          <div className="tag-field-row">
            <label className="tag-field" style={{ flex: 1 }}>
              <span className="tag-field-label">{t(lang, "tagFieldArtist")}</span>
              <input
                className="tag-field-input"
                value={artist}
                disabled={saving}
                onChange={(e) => {
                  dirtyFieldsRef.current.add("artist");
                  setArtist(e.target.value);
                }}
              />
            </label>

            <label className="tag-field" style={{ flex: 1 }}>
              <span className="tag-field-label">{t(lang, "tagFieldComposer")}</span>
              <input
                className="tag-field-input"
                value={composer}
                disabled={saving}
                onChange={(e) => {
                  dirtyFieldsRef.current.add("composer");
                  setComposer(e.target.value);
                }}
              />
            </label>
          </div>

          <div className="tag-field-row">
            <label className="tag-field" style={{ flex: 1 }}>
              <span className="tag-field-label">{t(lang, "tagFieldAlbum")}</span>
              <input
                className="tag-field-input"
                value={album}
                disabled={saving}
                onChange={(e) => {
                  dirtyFieldsRef.current.add("album");
                  setAlbum(e.target.value);
                }}
              />
            </label>

            <label className="tag-field" style={{ flex: "0 0 112px" }}>
              <span className="tag-field-label">{t(lang, "tagFieldYear")}</span>
              <input
                className="tag-field-input"
                inputMode="numeric"
                maxLength={4}
                placeholder="2026"
                value={year}
                disabled={saving}
                onChange={(e) => {
                  dirtyFieldsRef.current.add("year");
                  setYear(e.target.value.replace(/[^\d]/g, "").slice(0, 4));
                }}
              />
            </label>
          </div>

          <label className="tag-field">
            <span className="tag-field-label">{t(lang, "tagFieldComment")}</span>
            <input
              className="tag-field-input"
              value={comment}
              disabled={saving}
              onChange={(e) => {
                dirtyFieldsRef.current.add("comment");
                setComment(e.target.value);
              }}
            />
          </label>

          <div className="tag-field">
            <span className="tag-field-label">{t(lang, "tagFieldLyrics")}</span>
            <div className="tag-lyrics-row">
              <span className="tag-lyrics-status" title={lyricsFilePath || undefined}>
                {lyricsLabel}
              </span>
              <div className="tag-modal-cover-actions" style={{ marginTop: 0 }}>
                <button
                  type="button"
                  className="tag-modal-chip-btn"
                  disabled={saving}
                  onClick={() => void handleChooseLyrics()}
                >
                  <IconLyrics size={13} />
                  {t(lang, "tagLyricsPick")}
                </button>
                {hasEmbeddedLyrics && (
                  <button
                    type="button"
                    className="tag-modal-chip-btn danger"
                    disabled={saving}
                    onClick={handleRemoveLyrics}
                  >
                    <IconTrash size={12} />
                    {t(lang, "tagLyricsRemove")}
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="tag-field">
            <span className="tag-field-label">
              {t(lang, "customTagsTitle")} ({trackTags.length}/5)
            </span>
            {(() => {
              const draftLower = tagDraft.trim().replace(/^#+/, "").toLowerCase();
              const unselectedTags = allLibraryTags.filter(
                (tg) => !trackTags.includes(tg) && (!draftLower || tg.toLowerCase().includes(draftLower)),
              );
              const atLimit = trackTags.length >= 5;
              const commitNew = () => {
                const clean = tagDraft.trim().replace(/^#+/, "");
                setTagDropdownOpen(false);
                setTagDraft("");
                if (clean && !atLimit) {
                  onAddTag(track.id, clean);
                }
              };
              return (
                <div className="visual-tags-panel">
                  {/* Selected tags + inline "+ New Tag" trigger */}
                  <div className="visual-tags-row">
                    {trackTags.map((tag) => (
                      <span key={tag} className="custom-tag-chip active">
                        <span>{tag}</span>
                        <button
                          type="button"
                          className="custom-tag-chip-rm"
                          onClick={() => onRemoveTag(track.id, tag)}
                          aria-label={tag}
                        >
                          ×
                        </button>
                      </span>
                    ))}

                    {!atLimit &&
                      (tagDropdownOpen ? (
                        <input
                          ref={tagInputRef}
                          className="visual-tag-inline-input"
                          value={tagDraft}
                          disabled={saving}
                          placeholder={t(lang, "tagNew").replace(/\.+$/, "")}
                          onChange={(e) => setTagDraft(e.target.value)}
                          onBlur={commitNew}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === ",") {
                              e.preventDefault();
                              commitNew();
                            } else if (e.key === "Escape") {
                              e.preventDefault();
                              setTagDropdownOpen(false);
                              setTagDraft("");
                            }
                          }}
                        />
                      ) : (
                        <button
                          type="button"
                          className="visual-tag-new-btn"
                          disabled={saving}
                          onClick={() => {
                            setTagDropdownOpen(true);
                            window.setTimeout(() => tagInputRef.current?.focus(), 10);
                          }}
                        >
                          + {t(lang, "tagNew").replace(/\.+$/, "")}
                        </button>
                      ))}
                  </div>

                  {/* All other existing library tags drawn directly as clickable chips */}
                  {unselectedTags.length > 0 && (
                    <div className="visual-tags-pool">
                      {unselectedTags.map((tag) => (
                        <button
                          key={tag}
                          type="button"
                          className="custom-tag-chip"
                          disabled={saving || atLimit}
                          onClick={() => onAddTag(track.id, tag)}
                        >
                          + {tag}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
        </div>

        {error && <div className="tag-modal-error">{error}</div>}

        <div className="tag-modal-foot">
          <button type="button" className="tag-modal-btn" disabled={saving} onClick={onClose}>
            {t(lang, "btnCancel")}
          </button>
          <button type="submit" className="tag-modal-btn primary" disabled={saving}>
            {saving ? t(lang, "btnSaving") : t(lang, "btnSave")}
          </button>
        </div>
      </form>
    </div>
  );
}
