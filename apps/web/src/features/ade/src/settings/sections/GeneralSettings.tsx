import { SettingsRow, SettingsSection, Switch } from "@/features/ade/components/ui"
import { requestJson } from "../../api"
import type { Settings } from "../../useSettings"
import { useI18n } from "../../i18n/I18nContext"

const isMac = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform)

export function GeneralSettings({
  settings,
  update,
}: {
  settings: Settings
  update: (patch: Partial<Settings>) => void
}) {
  const { t } = useI18n()

  const togglePreventSleep = (value: boolean) => {
    update({ preventSleep: value })
    void requestJson("/api/system/prevent-sleep", "POST", { enabled: value }).catch(() => undefined)
  }

  return (
    <>
      <SettingsSection title="Application" description="Manage ADE desktop and background behavior.">
        <SettingsRow
          title="Prevent sleep"
          description="Prevent the computer from sleeping while ADE is running."
        >
          <Switch
            label="Prevent sleep"
            checked={settings.preventSleep}
            onCheckedChange={togglePreventSleep}
          />
        </SettingsRow>
        <SettingsRow
          title="Keep in menu bar"
          description="Keep ADE accessible from the menu bar and running in the background when all windows are closed."
        >
          <Switch
            label="Keep in menu bar"
            checked={settings.keepInMenuBar}
            onCheckedChange={value => update({ keepInMenuBar: value })}
          />
        </SettingsRow>
        <SettingsRow title={t("settings.general.restoreLastView")} description={t("settings.general.restoreLastViewDesc")}>
          <Switch
            label={t("settings.general.restoreLastView")}
            checked={settings.restoreLastView}
            onCheckedChange={value => update({ restoreLastView: value })}
          />
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title="Input Box" description="Configure how messages are sent and queued in the chat composer.">
        <SettingsRow
          title="Queued messages"
          description="Configure when follow-up messages are sent while an agent is working."
        >
          <div className="st-segmented" role="radiogroup" aria-label="Queued messages">
            <button
              type="button"
              role="radio"
              aria-checked={settings.queuedMessageMode === "queue"}
              className={settings.queuedMessageMode === "queue" ? "is-active" : ""}
              onClick={() => update({ queuedMessageMode: "queue" })}
            >
              Queue
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={settings.queuedMessageMode === "immediate"}
              className={settings.queuedMessageMode === "immediate" ? "is-active" : ""}
              onClick={() => update({ queuedMessageMode: "immediate" })}
            >
              Send Immediately
            </button>
          </div>
        </SettingsRow>
        <SettingsRow
          title="Send message"
          description="Choose which key sends a message in the chat composer."
        >
          <div className="st-segmented" role="radiogroup" aria-label="Send message key">
            <button
              type="button"
              role="radio"
              aria-checked={settings.sendMessageKey === "enter"}
              className={settings.sendMessageKey === "enter" ? "is-active" : ""}
              onClick={() => update({ sendMessageKey: "enter" })}
            >
              Enter
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={settings.sendMessageKey === "mod-enter"}
              className={settings.sendMessageKey === "mod-enter" ? "is-active" : ""}
              onClick={() => update({ sendMessageKey: "mod-enter" })}
            >
              {isMac ? "Cmd+Enter" : "Ctrl+Enter"}
            </button>
          </div>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title={t("settings.general.newSessions")}>
        <SettingsRow
          title={t("settings.general.defaultWorkspace")}
          description={t("settings.general.defaultWorkspaceDesc")}
        >
          <select
            className="st-select"
            value={settings.defaultWorkspaceKind}
            onChange={event => update({ defaultWorkspaceKind: event.target.value as Settings["defaultWorkspaceKind"] })}
          >
            <option value="worktree">{t("settings.general.workspaceWorktree")}</option>
            <option value="checkout">{t("settings.general.workspaceCheckout")}</option>
            <option value="none">{t("settings.general.workspaceNone")}</option>
          </select>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title={t("settings.general.archiving")}>
        <SettingsRow
          title={t("settings.general.archiveRemovesWorktree")}
          description={t("settings.general.archiveRemovesWorktreeDesc")}
        >
          <Switch
            label={t("settings.general.archiveRemovesWorktree")}
            checked={settings.archiveRemovesWorktree}
            onCheckedChange={value => update({ archiveRemovesWorktree: value })}
          />
        </SettingsRow>
      </SettingsSection>
    </>
  )
}
