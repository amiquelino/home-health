const BASE = 'https://homehealth.com.br/fhir/StructureDefinition';

export const HH_EXT = {
  // Patient
  CPF: `${BASE}/cpf`,
  CNS: 'https://rnds.saude.gov.br/fhir/r4/StructureDefinition/CNS',

  // Practitioner credentials
  CREFITO: `${BASE}/crefito`,
  CRP: `${BASE}/crp`,
  CRN: `${BASE}/crn`,
  CFO: `${BASE}/cfo`,

  // Appointment
  HOME_VISIT: `${BASE}/home-visit`,
  HOME_VISIT_ADDRESS: `${BASE}/home-visit-address`,
  CHARGE_AMOUNT: `${BASE}/charge-amount`,
  PAYMENT_STATUS: `${BASE}/payment-status`,

  // Clinical note type (on ClinicalImpression)
  NOTE_TYPE: `${BASE}/note-type`,

  // SOAP note (evoluções)
  SOAP_S: `${BASE}/soap-s`,
  SOAP_O: `${BASE}/soap-o`,
  SOAP_A: `${BASE}/soap-a`,
  SOAP_P: `${BASE}/soap-p`,

  // Anamnese (avaliações)
  ANAMNESIS_CC:  `${BASE}/anamnesis-chief-complaint`,
  ANAMNESIS_HDA: `${BASE}/anamnesis-present-illness`,
  ANAMNESIS_HPP: `${BASE}/anamnesis-past-history`,
  ANAMNESIS_OBJ: `${BASE}/anamnesis-objective`,

  // Payment provider (per practitioner/clinic)
  PAYMENT_PROVIDER_TYPE: `${BASE}/payment-provider-type`,
  PAYMENT_PROVIDER_KEY: `${BASE}/payment-provider-key`,

  // Onboarding
  ONBOARDED: `${BASE}/onboarded`,
  SPECIALTY: `${BASE}/specialty`,
  DEFAULT_PRICE: `${BASE}/default-price`,

  // Confirmation audit (AuditEvent)
  DECIDED_BY: `${BASE}/decided-by`,
  DECIDED_REASON: `${BASE}/decided-reason`,
  MESSAGE_ID_HASH: `${BASE}/message-id-hash`,
  SUGGESTED_ACTION: `${BASE}/suggested-action`,
  SUGGESTED_REASON: `${BASE}/suggested-reason`,
  STAFF_OUTCOME: `${BASE}/staff-outcome`,

  // Tenant / SaaS
  OWNER_ID: `${BASE}/owner-id`,
  PROJECT_ID: `${BASE}/project-id`,
  SUBSCRIPTION_PLAN: `${BASE}/subscription-plan`,
  SUBSCRIPTION_STATUS: `${BASE}/subscription-status`,
  ASAAS_CUSTOMER_ID: `${BASE}/asaas-customer-id`,
  ASAAS_SUBSCRIPTION_ID: `${BASE}/asaas-subscription-id`,
  CREATED_AT: `${BASE}/created-at`,
  USER_ROLE: `${BASE}/user-role`,
} as const;

export type HHExtKey = keyof typeof HH_EXT;

export function getExtension(
  resource: { extension?: Array<{ url: string; valueString?: string }> },
  key: HHExtKey
): string | undefined {
  return resource.extension?.find((e) => e.url === HH_EXT[key])?.valueString;
}

export function setExtension(
  extensions: Array<{ url: string; valueString?: string }>,
  key: HHExtKey,
  value: string
): void {
  const existing = extensions.find((e) => e.url === HH_EXT[key]);
  if (existing) {
    existing.valueString = value;
  } else {
    extensions.push({ url: HH_EXT[key], valueString: value });
  }
}
