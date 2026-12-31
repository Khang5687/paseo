import { useRpc, useSettings } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsRow, SettingsSection, SettingsSelect, SettingsSwitch, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import type { JobTerms } from "../shared/approval";
import { deleteSavedTexts, savedTexts } from "../shared/saved-texts";
import { sendSettings } from "../shared/settings";
import { spanText } from "./times";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const WAITS = [0, 5 * MINUTE, 10 * MINUTE, 20 * MINUTE, 30 * MINUTE, HOUR, 2 * HOUR];
const LASTS = [4 * HOUR, 12 * HOUR, 24 * HOUR, 72 * HOUR, 168 * HOUR];

const optionsOf = (spans: readonly number[]) => spans.map((ms) => ({ value: String(ms), label: ms === 0 ? "At once" : spanText(ms) }));

/** The second half of a double tap is no second thought. */
const SURE_AFTER_MS = 500;

/** The texts he changed, of this card and the post card. They stay until he deletes them. */
function LearnedTexts() {
  const read = useRpc(savedTexts);
  const deleteAll = useRpc(deleteSavedTexts);
  const toast = useToast();
  const { data, error, refetch } = useQuery({ queryKey: ["chatbridge-saved-texts"], queryFn: () => read({}), staleTime: 0 });
  const [asking, setAsking] = useState(false);
  const askedAt = useRef(0);
  const press = async () => {
    if (!asking) {
      askedAt.current = Date.now();
      return setAsking(true);
    }
    if (Date.now() - askedAt.current < SURE_AFTER_MS) return;
    setAsking(false);
    try {
      const { ok } = await deleteAll({});
      if (!ok) toast.show("Only you can delete them, from the Paseo app", { variant: "warning" });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not reach the host");
    }
    await refetch();
  };
  const row = { label: "Texts to learn from", error: error?.message };
  return (
    <SettingsSection title="Learn from this">
      <SettingsCard>
        {data?.count ? (
          <SettingsAction
            {...row}
            hint={`${data.count} saved on this host. ${asking ? "Tap again to delete them for good." : "What agents wrote, and what you made of it."}`}
            actionLabel={asking ? "Yes, delete all" : "Delete all"}
            onPress={() => void press()}
          />
        ) : (
          <SettingsRow {...row} hint={data ? "None saved on this host" : undefined} />
        )}
      </SettingsCard>
    </SettingsSection>
  );
}

export function SendSettings() {
  return (
    <>
      <JobSettings />
      <LearnedTexts />
    </>
  );
}

/** What a send that waits for a job starts with. Each card can change it. */
function JobSettings() {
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
