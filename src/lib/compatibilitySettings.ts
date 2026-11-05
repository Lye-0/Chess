import {
  doc,
  onSnapshot,
  serverTimestamp,
  setDoc,
  type FirestoreError,
  type Unsubscribe,
} from "firebase/firestore";
import { db } from "./firebase";
import { defaultOrganizationId } from "./people";

export type CompatibilitySettings = {
  employeeEvaluationEnabled: boolean;
};

export const defaultCompatibilitySettings: CompatibilitySettings = {
  employeeEvaluationEnabled: true,
};

export function normalizeCompatibilitySettings(
  data?: Record<string, unknown>,
): CompatibilitySettings {
  return {
    employeeEvaluationEnabled:
      typeof data?.employeeEvaluationEnabled === "boolean"
        ? data.employeeEvaluationEnabled
        : defaultCompatibilitySettings.employeeEvaluationEnabled,
  };
}

function getCompatibilitySettingsDocument(organizationId: string) {
  return doc(db, "organizations", organizationId, "settings", "compatibility");
}

export function subscribeCompatibilitySettings(
  onNext: (settings: CompatibilitySettings) => void,
  onError?: (error: FirestoreError) => void,
  organizationId = defaultOrganizationId,
): Unsubscribe {
  return onSnapshot(
    getCompatibilitySettingsDocument(organizationId),
    (snapshot) => onNext(normalizeCompatibilitySettings(snapshot.data())),
    onError,
  );
}

export async function updateCompatibilitySettings(
  settings: CompatibilitySettings,
  organizationId = defaultOrganizationId,
) {
  await setDoc(
    getCompatibilitySettingsDocument(organizationId),
    {
      ...normalizeCompatibilitySettings(settings),
      updatedAt: serverTimestamp(),
    },
    { merge: true },
  );
}
