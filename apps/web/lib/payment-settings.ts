import 'server-only';
import type { Basic } from '@medplum/fhirtypes';
import type { ProviderType } from '@hh/billing';
import { HH_EXT } from '@hh/fhir';
import { asService, fhirCreate, fhirSearch, fhirUpdate } from './medplum-client';
import { inPractice } from './practice';
import { PAYMENT_SETTINGS_CODE } from './practice-policy';

/**
 * A practitioner's payment provider settings, kept in a `Basic` resource. Basic is not in the
 * practice policy, so no user request can read it: the provider API key would otherwise sit on
 * the Practitioner, which every member of the practice reads. Only these functions touch it, as
 * the service; callers pass the session's own practitioner.
 */
export interface PaymentSettings {
  type?: ProviderType;
  apiKey?: string;
}

async function find(practitionerId: string): Promise<Basic | undefined> {
  const { system, code } = PAYMENT_SETTINGS_CODE;
  const [found] = await fhirSearch<Basic>('Basic', {
    code: `${system}|${code}`,
    subject: `Practitioner/${practitionerId}`,
  });
  return found;
}

const ext = (b: Basic | undefined, url: string) => b?.extension?.find((e) => e.url === url)?.valueString;

export async function getPaymentSettings(practitionerId: string): Promise<PaymentSettings> {
  const basic = await asService(() => find(practitionerId));
  return {
    type: ext(basic, HH_EXT.PAYMENT_PROVIDER_TYPE) as ProviderType | undefined,
    apiKey: ext(basic, HH_EXT.PAYMENT_PROVIDER_KEY),
  };
}

export async function savePaymentSettings(
  practitionerId: string,
  practiceId: string,
  settings: Required<PaymentSettings>
): Promise<void> {
  const resource: Basic = {
    resourceType: 'Basic',
    code: { coding: [PAYMENT_SETTINGS_CODE] },
    subject: { reference: `Practitioner/${practitionerId}` },
    extension: [
      { url: HH_EXT.PAYMENT_PROVIDER_TYPE, valueString: settings.type },
      { url: HH_EXT.PAYMENT_PROVIDER_KEY, valueString: settings.apiKey },
    ],
  };
  await asService(async () => {
    const existing = await find(practitionerId);
    if (existing?.id) {
      await fhirUpdate<Basic>('Basic', existing.id, { ...resource, id: existing.id, meta: existing.meta });
    } else {
      await fhirCreate<Basic>('Basic', inPractice(resource, practiceId));
    }
  });
}
