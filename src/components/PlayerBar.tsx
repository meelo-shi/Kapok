/**
 * @file Bottom transport bar combining the two-state waveform seekbar, now-playing cover/title
 * trigger, playback controls (favorite, prev/play/next, mode), and accessible volume slider.
 */
import { useRef } from "react";
import { t } from "../theme/i18n";
import {
  IconDiscPlaceholder,
  IconHeart,
  IconNext,
  IconPause,
  IconPlay,
  IconPlaybackMode,
  IconPrev,
  IconVolume,
} from "../theme/icons";
import type { PlayerStore } from "../state/useStore";
import { WaveformBar } from "./WaveformBar";

interface PlayerBarProps {
  store: PlayerStore;
}

export function PlayerBar({ store }: PlayerBarProps) {
  const { settings, playback, currentTrack, favoriteTrackIds } = store;
  const lang = settings.lang;
  const volRef = useRef<HTMLDivElement>(null);
  const draggingVolRef = useRef(false);

  const isFav = currentTrack ? favoriteTrackIds.includes(currentTrack.id) : false;
  const displayVol = playback.muted ? 0 : playback.volume;

  const modeTip =
    playback.mode === "repeat_one"
      ? t(lang, "tipModeRepeatOne")
      : playback.mode === "shuffle"
        ? t(lang, "tipModeShuffle")
        : t(lang, "tipModeSequential");

  const updateVolumeAt = (clientX: number) => {
    const el = volRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const ratio = (clientX - rect.left) / Math.max(1, rect.width);
    store.setVolume(ratio);
  };

  return (
    <div className="player-bar-wrap">
      <WaveformBar
        positionSec={playback.positionSec}
        durationSec={playback.durationSec}
        peaks={playback.waveformPeaks}
        waveformEnabled={settings.waveformEnabled}
        theme={settings.theme}
        accent={settings.accent}
        onSeek={store.seekTo}
      />

      <div className="player-bar">
        {/* Left: Cover + Title + Artist (toggle Now Playing overlay when playing) */}
        <div
          className="player-left"
          role={currentTrack ? "button" : undefined}
          tabIndex={currentTrack ? 0 : -1}
          title={currentTrack ? t(lang, "tipDetails") : undefined}
          style={currentTrack ? undefined : { cursor: "default", pointerEvents: "none" }}
          onClick={() => {
            if (currentTrack) store.setNowPlayingOpen(!store.nowPlayingOpen);
          }}
          onKeyDown={(e) => {
            if (currentTrack && (e.key === "Enter" || e.key === " ")) {
              e.preventDefault();
              e.stopPropagation();
              store.setNowPlayingOpen(!store.nowPlayingOpen);
            }
          }}
        >
          <div className="cover-thumb" style={{ width: 46, height: 46, borderRadius: 7 }}>
            {currentTrack?.coverUrl ? (
              <img src={currentTrack.coverUrl} alt="" />
            ) : (
              <IconDiscPlaceholder size={22} />
            )}
          </div>
          {currentTrack && (
            <div className="player-now-text">
              <span className="player-now-title">{currentTrack.title}</span>
              {currentTrack.artist && <span className="player-now-artist">{currentTrack.artist}</span>}
            </div>
          )}
        </div>

        {/* Center: [Heart] [Prev] (Play/Pause) [Next] [Mode] */}
        <div className="player-center">
          <button
            type="button"
            className={`icon-btn${isFav ? " heart-active" : ""}`}
            title={t(lang, isFav ? "tipUnfav" : "tipFav")}
            disabled={!currentTrack}
            style={{ opacity: currentTrack ? 1 : 0.4 }}
            onClick={() => currentTrack && store.toggleFavoriteTrack(currentTrack.id)}
          >
            <IconHeart size={16} filled={isFav} />
          </button>

          <button
            type="button"
            className="icon-btn"
            title={t(lang, "tipPrev")}
            onClick={() => store.stepTrack(-1)}
          >
            <IconPrev size={16} />
          </button>

          <button
            type="button"
            className="play-btn-circle"
            title={t(lang, "tipPlay")}
            onClick={store.togglePlayPause}
          >
            {playback.isPlaying ? <IconPause size={18} /> : <IconPlay size={18} />}
          </button>

          <button
            type="button"
            className="icon-btn"
            title={t(lang, "tipNext")}
            onClick={() => store.stepTrack(1)}
          >
            <IconNext size={16} />
          </button>

          <button
            type="button"
            className={`icon-btn${playback.mode !== "sequential" ? " accent-active" : ""}`}
            title={modeTip}
            onClick={store.cyclePlaybackMode}
          >
            <IconPlaybackMode mode={playback.mode} size={16} />
          </button>
        </div>

        {/* Right: Mute + Persistent Horizontal Volume Slider */}
        <div className="player-right">
          <button
            type="button"
            className="icon-btn"
            title={t(lang, "tipMute")}
            onClick={store.toggleMute}
          >
            <IconVolume size={16} muted={playback.muted || playback.volume <= 0.001} />
          </button>
          <div
            ref={volRef}
            className="vol-slider-wrap"
            role="slider"
            tabIndex={0}
            aria-label={t(lang, "tipMute")}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(displayVol * 100)}
            onKeyDown={(e) => {
              if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
                e.preventDefault();
                store.setVolume(displayVol - 0.05);
              } else if (e.key === "ArrowRight" || e.key === "ArrowUp") {
                e.preventDefault();
                store.setVolume(displayVol + 0.05);
              }
            }}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              draggingVolRef.current = true;
              updateVolumeAt(e.clientX);
            }}
            onPointerMove={(e) => {
              if (draggingVolRef.current) updateVolumeAt(e.clientX);
            }}
            onPointerUp={(e) => {
              if (!draggingVolRef.current) return;
              draggingVolRef.current = false;
              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                e.currentTarget.releasePointerCapture(e.pointerId);
              }
            }}
            onPointerCancel={(e) => {
              if (!draggingVolRef.current) return;
              draggingVolRef.current = false;
              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                e.currentTarget.releasePointerCapture(e.pointerId);
              }
            }}
          >
            <div className="vol-track">
              <div className="vol-fill" style={{ width: `${displayVol * 100}%` }} />
              <div className="vol-thumb" style={{ left: `${displayVol * 100}%` }} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
