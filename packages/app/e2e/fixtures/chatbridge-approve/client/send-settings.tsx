import { useSettings } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsRow, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import type { JobTerms } from "../shared/approval";
import { sendSettings } from "../shared/settings";
import { spanText } from "./times";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const WAITS = [0, 5 * MINUTE, 10 * MINUTE, 20 * MINUTE, 30 * MINUTE, HOUR, 2 * HOUR];
const LASTS = [4 * HOUR, 12 * HOUR, 24 * HOUR, 72 * HOUR, 168 * HOUR];

const optionsOf = (spans: readonly number[]) => spans.map((ms) => ({ value: String(ms), label: ms === 0 ? "None, at once" : spanText(ms) }));

/** What a send that waits for a job starts with. Each card can change it. */
export function SendSettings() {
  const settings = useSettings(sendSettings);
  if (settings.status !== "ready") {
    return (
      <SettingsSection title="When a job is done">
        <SettingsCard>
          <SettingsRow label={settings.status === "loading" ? "Loading" : settings.error} />
        </SettingsCard>
      </SettingsSection>
    );
  }
  const { values, revision, saving, saveError } = settings;
  const save = (change: Partial<JobTerms>) => void settings.save({ ...values, ...change }, revision);
  return (
    <SettingsSection title="When a job is done">
      <SettingsCard>
        <SettingsSelect
          label="Time to stop it"
          hint="Between the finished message and the send. The agent can ask for another time, and you can change it on each card."
          error={saveError}
          value={String(values.waitMs)}
          options={optionsOf(WAITS)}
          onValueChange={(waitMs) => save({ waitMs: Number(waitMs) })}
          disabled={saving}
        />
        <SettingsSwitch
          label="Also at night"
          hint="Off: what would go out between 22:00 and 07:00 waits until 07:00. A time you pick yourself always counts."
          value={values.anyHour}
          onValueChange={(anyHour) => save({ anyHour })}
          disabled={saving}
        />
        <SettingsSelect
          label="Your yes lasts"
          hint="A job that takes longer asks you again."
          value={String(values.validMs)}
          options={optionsOf(LASTS)}
          onValueChange={(validMs) => save({ validMs: Number(validMs) })}
          disabled={saving}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
