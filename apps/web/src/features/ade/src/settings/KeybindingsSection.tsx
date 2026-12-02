import { useEffect, useMemo, useState } from "react"
import { Plus, RotateCcw, Trash2 } from "lucide-react"
import { SearchInput } from "@/features/ade/components/ui"
import { useI18n } from "../i18n/I18nContext"
import { usePlugins } from "../marketplace/usePlugins"
import type { TranslationKey } from "../i18n"
import {
  BUILTIN_KEYBINDINGS,
  CUSTOM_ACTION_OPTIONS,
  DEFAULT_KEYBINDINGS,
  OMARCHY_CUSTOM_KEYBINDINGS,
  OMARCHY_KEYBINDINGS,
  eventToChord,
  formatShortcut,
  resolveKeybindings,
  type CustomKeybinding,
  type CustomKeybindingAction,
  type KeybindingId,
} from "../keybindings"

type RecordingTarget =
  | { kind: "builtin"; id: KeybindingId }
  | { kind: "custom"; id: string }
  | { kind: "draft" }
  | null

export function KeybindingsSection({
  overrides,
  customBindings,
  onChangeOverrides,
  onChangeCustomBindings,
}: {
  overrides: Record<string, string>
  customBindings: CustomKeybinding[]
  onChangeOverrides: (next: Record<string, string>) => void
  onChangeCustomBindings: (next: CustomKeybinding[]) => void
}) {
  const { t } = useI18n()
  const plugins = usePlugins()
  const omarchyInstalled = plugins.isModuleEnabled("omarchy-keymap")
  const [recording, setRecording] = useState<RecordingTarget>(null)
  const [search, setSearch] = useState("")
  const [adding, setAdding] = useState(false)
  const [draftAction, setDraftAction] = useState<CustomKeybindingAction>("panel:diff")
  const [draftArg, setDraftArg] = useState("/plan")
  const [draftLabel, setDraftLabel] = useState("")
  const [draftChord, setDraftChord] = useState("")

  const resolved = useMemo(() => resolveKeybindings(overrides), [overrides])
  const hasAnyOverride = useMemo(
    () => BUILTIN_KEYBINDINGS.some(spec => resolved[spec.id] !== spec.defaultChord),
    [resolved],
  )

  // Map lowercased chord -> list of action labels using it, for conflict detection
  const chordOwners = useMemo(() => {
    const map = new Map<string, string[]>()
    const add = (chord: string, label: string) => {
      const key = chord.trim().toLowerCase()
      if (!key) return
      const list = map.get(key) ?? []
      list.push(label)
      map.set(key, list)
    }
    for (const spec of BUILTIN_KEYBINDINGS) add(resolved[spec.id], spec.label)
    for (const custom of customBindings) add(custom.chord, custom.label)
    return map
  }, [resolved, customBindings])

  // Global capture listener while recording so app shortcuts don't fire during rebinding
  useEffect(() => {
    if (!recording) return
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault()
      e.stopPropagation()
      e.stopImmediatePropagation()

      if (e.key === "Escape") {
        setRecording(null)
        return
      }
      if ((e.key === "Backspace" || e.key === "Delete") && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        if (recording.kind === "builtin") {
          onChangeOverrides({ ...overrides, [recording.id]: "" })
        } else if (recording.kind === "custom") {
          onChangeCustomBindings(customBindings.map(item => (item.id === recording.id ? { ...item, chord: "" } : item)))
        } else {
          setDraftChord("")
        }
        setRecording(null)
        return
      }

      const chord = eventToChord(e)
      if (!chord) return

      if (recording.kind === "builtin") {
        const next = { ...overrides }
        if (chord === DEFAULT_KEYBINDINGS[recording.id]) delete next[recording.id]
        else next[recording.id] = chord
        onChangeOverrides(next)
      } else if (recording.kind === "custom") {
        onChangeCustomBindings(customBindings.map(item => (item.id === recording.id ? { ...item, chord } : item)))
      } else {
        setDraftChord(chord)
      }
      setRecording(null)
    }

    window.addEventListener("keydown", onKeyDown, true)
    return () => window.removeEventListener("keydown", onKeyDown, true)
  }, [recording, overrides, customBindings, onChangeOverrides, onChangeCustomBindings])

  const selectedActionMeta = CUSTOM_ACTION_OPTIONS.find(o => o.action === draftAction) ?? CUSTOM_ACTION_OPTIONS[0]

  const conflictFor = (chord: string, selfLabel: string): string | null => {
    const key = chord.trim().toLowerCase()
    if (!key) return null
    const others = (chordOwners.get(key) ?? []).filter(l => l !== selfLabel)
    return others.length > 0 ? others[0] : null
  }

  function addCustomBinding() {
    if (!draftChord.trim()) return
    const baseLabel = draftLabel.trim()
      || (selectedActionMeta.needsArg
        ? `Run ${draftArg.trim() || "/plan"}`
        : selectedActionMeta.label)
    const entry: CustomKeybinding = {
      id: `kb-${crypto.randomUUID().slice(0, 8)}`,
      label: baseLabel,
      action: draftAction,
      ...(selectedActionMeta.needsArg ? { arg: draftArg.trim() || "/plan" } : {}),
      chord: draftChord.trim(),
    }
    onChangeCustomBindings([...customBindings, entry])
    setDraftLabel("")
    setDraftChord("")
    setAdding(false)
  }

  const isOmarchyActive = useMemo(
    () => overrides.commandCenter === OMARCHY_KEYBINDINGS.commandCenter && overrides.openInbox === OMARCHY_KEYBINDINGS.openInbox,
    [overrides],
  )

  const applyOmarchyPreset = () => {
    onChangeOverrides({ ...overrides, ...OMARCHY_KEYBINDINGS })
    const existingIds = new Set(customBindings.map(c => c.id))
    const merged = [...customBindings, ...OMARCHY_CUSTOM_KEYBINDINGS.filter(c => !existingIds.has(c.id))]
    onChangeCustomBindings(merged)
  }

  const applyDefaultPreset = () => {
    onChangeOverrides({})
    onChangeCustomBindings(customBindings.filter(c => !c.id.startsWith("omarchy-")))
  }

  return (
    <section className="st-section">
      {omarchyInstalled ? (
      <div className="st-card" style={{ marginBottom: "0.9rem" }}>
        <div className="st-row">
          <div className="st-row-text">
            <span className="st-row-title">Keymap preset</span>
            <p>Switch between ADE defaults and an Omarchy / Hyprland keyboard-first workflow (Mod+Space launcher, Mod+H/L navigation, Mod+Shift+D/F/P/R/B panels).</p>
          </div>
          <div className="st-row-control">
            <div className="st-segmented" role="radiogroup" aria-label="Keymap preset">
              <button
                type="button"
                role="radio"
                aria-checked={!isOmarchyActive}
                className={!isOmarchyActive ? "is-active" : ""}
                onClick={applyDefaultPreset}
              >
                Default
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={isOmarchyActive}
                className={isOmarchyActive ? "is-active" : ""}
                onClick={applyOmarchyPreset}
              >
                Omarchy (Hyprland)
              </button>
            </div>
          </div>
        </div>
      </div>
      ) : null}

      <div className="st-kb-section-head">
        <div>
          <h2>{t("settings.kb.title")}</h2>
          <p className="st-section-desc">
            {t("settings.kb.desc")}
          </p>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {hasAnyOverride ? (
            <button
              type="button"
              className="st-button is-quiet"
              onClick={() => onChangeOverrides({})}
              title={t("settings.kb.resetAllTitle")}
            >
              <RotateCcw className="size-3.5 inline mr-1" /> {t("common.resetAll")}
            </button>
          ) : null}
          <button
            type="button"
            className="st-button"
            onClick={() => setAdding(v => !v)}
          >
            <Plus className="size-3.5 inline mr-1" /> {t("settings.kb.addShortcut")}
          </button>
        </div>
      </div>

      <div style={{ marginBottom: "0.75rem" }}>
        <SearchInput
          value={search}
          onValueChange={setSearch}
          placeholder="Search shortcuts…"
          aria-label="Search shortcuts"
        />
      </div>

      {/* Inline Custom Shortcut Creator */}
      {adding ? (
        <div className="st-card st-kb-creator">
          <div className="st-row">
            <div className="st-row-text">
              <label htmlFor="kb-custom-action">{t("settings.kb.action")}</label>
              <p>{t("settings.kb.actionDesc")}</p>
            </div>
            <div className="st-row-control">
              <select
                id="kb-custom-action"
                className="st-select"
                value={draftAction}
                onChange={e => setDraftAction(e.target.value as CustomKeybindingAction)}
              >
                {CUSTOM_ACTION_OPTIONS.map(opt => (
                  <option key={opt.action} value={opt.action}>{t(`kb.custom.${opt.action}` as TranslationKey)}</option>
                ))}
              </select>
            </div>
          </div>

          {selectedActionMeta.needsArg ? (
            <div className="st-row">
              <div className="st-row-text">
                <label htmlFor="kb-custom-arg">{t("settings.kb.slashCommand")}</label>
                <p>{t("settings.kb.slashCommandDesc")}</p>
              </div>
              <div className="st-row-control">
                <input
                  id="kb-custom-arg"
                  className="st-input font-mono !text-[12px]"
                  value={draftArg}
                  placeholder={selectedActionMeta.placeholder}
                  onChange={e => setDraftArg(e.target.value)}
                />
              </div>
            </div>
          ) : null}

          <div className="st-row">
            <div className="st-row-text">
              <label htmlFor="kb-custom-label">{t("settings.kb.label")}</label>
              <p>{t("settings.kb.labelDesc")}</p>
            </div>
            <div className="st-row-control">
              <input
                id="kb-custom-label"
                className="st-input"
                placeholder={selectedActionMeta.label}
                value={draftLabel}
                onChange={e => setDraftLabel(e.target.value)}
              />
            </div>
          </div>

          <div className="st-row">
            <div className="st-row-text">
              <label>{t("settings.kb.shortcut")}</label>
              <p>{t("settings.kb.shortcutDesc")}</p>
            </div>
            <div className="st-row-control">
              <button
                type="button"
                className={`st-kbd-btn ${recording?.kind === "draft" ? "is-recording" : ""}`}
                aria-label={t("settings.kb.recordCustomShortcut")}
                onClick={() => setRecording(r => (r?.kind === "draft" ? null : { kind: "draft" }))}
              >
                {recording?.kind === "draft" ? t("settings.kb.pressKeys") : formatShortcut(draftChord)}
              </button>
              <button type="button" className="st-button is-quiet" onClick={() => { setAdding(false); setRecording(null) }}>
                {t("common.cancel")}
              </button>
              <button type="button" className="st-button is-primary" disabled={!draftChord.trim()} onClick={addCustomBinding}>
                {t("common.add")}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Built-in Shortcuts Card */}
      <div className="st-card">
        {BUILTIN_KEYBINDINGS.filter(spec => {
          const q = search.trim().toLowerCase()
          if (!q) return true
          const label = t(`kb.builtin.${spec.id}.label` as TranslationKey).toLowerCase()
          const desc = t(`kb.builtin.${spec.id}.desc` as TranslationKey).toLowerCase()
          const chord = (resolved[spec.id] ?? "").toLowerCase()
          return label.includes(q) || desc.includes(q) || chord.includes(q)
        }).map(spec => {
          const chord = resolved[spec.id]
          const modified = chord !== spec.defaultChord
          const isRec = recording?.kind === "builtin" && recording.id === spec.id
          const specLabel = t(`kb.builtin.${spec.id}.label` as TranslationKey)
          const specDesc = t(`kb.builtin.${spec.id}.desc` as TranslationKey)
          const conflict = conflictFor(chord, spec.label)
          return (
            <div key={spec.id} className="st-row">
              <div className="st-row-text">
                <span className="st-row-title">{specLabel}</span>
                <p>
                  {specDesc}
                  {conflict ? <span className="st-kb-conflict"> · {t("settings.kb.conflictWith", { name: conflict })}</span> : null}
                </p>
              </div>
              <div className="st-row-control">
                {modified ? (
                  <button
                    type="button"
                    className="st-prov-icon-btn"
                    title={t("settings.kb.resetToDefault")}
                    aria-label={t("settings.kb.resetToDefault")}
                    onClick={() => {
                      const next = { ...overrides }
                      delete next[spec.id]
                      onChangeOverrides(next)
                    }}
                  >
                    <RotateCcw className="size-3.5" />
                  </button>
                ) : null}
                <button
                  type="button"
                  className={`st-kbd-btn ${isRec ? "is-recording" : ""} ${!chord ? "is-unbound" : ""}`}
                  aria-label={t("settings.kb.changeShortcutFor", { label: specLabel })}
                  onClick={() => setRecording(isRec ? null : { kind: "builtin", id: spec.id })}
                >
                  {isRec ? t("settings.kb.pressKeys") : formatShortcut(chord)}
                </button>
              </div>
            </div>
          )
        })}

        {/* User-defined Custom Shortcuts */}
        {customBindings.map(item => {
          const isRec = recording?.kind === "custom" && recording.id === item.id
          const actionLabel = CUSTOM_ACTION_OPTIONS.find(o => o.action === item.action)?.label ?? item.action
          const conflict = conflictFor(item.chord, item.label)
          return (
            <div key={item.id} className="st-row">
              <div className="st-row-text">
                <span className="st-row-title">
                  {item.label} <span className="st-kb-custom-tag">{t("common.custom")}</span>
                </span>
                <p>
                  {item.action === "slash" && item.arg ? `${t("common.run")} ${item.arg}` : actionLabel}
                  {conflict ? <span className="st-kb-conflict"> · {t("settings.kb.conflictWith", { name: conflict })}</span> : null}
                </p>
              </div>
              <div className="st-row-control">
                <button
                  type="button"
                  className={`st-kbd-btn ${isRec ? "is-recording" : ""} ${!item.chord ? "is-unbound" : ""}`}
                  aria-label={t("settings.kb.changeShortcutFor", { label: item.label })}
                  onClick={() => setRecording(isRec ? null : { kind: "custom", id: item.id })}
                >
                  {isRec ? t("settings.kb.pressKeys") : formatShortcut(item.chord)}
                </button>
                <button
                  type="button"
                  className="st-prov-icon-btn"
                  title={t("settings.kb.deleteShortcut")}
                  aria-label={t("settings.kb.deleteShortcut")}
                  onClick={() => onChangeCustomBindings(customBindings.filter(c => c.id !== item.id))}
                >
                  <Trash2 className="size-3.5" />
                </button>
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}
