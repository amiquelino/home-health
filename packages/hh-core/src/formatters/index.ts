export function formatCPF(cpf: string): string {
  return cpf.replace(/\D/g, '').replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4');
}

export function formatCNPJ(cnpj: string): string {
  return cnpj.replace(/\D/g, '').replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5');
}

export function formatPhone(phone: string): string {
  const d = phone.replace(/\D/g, '');
  if (d.length === 11) return d.replace(/(\d{2})(\d{5})(\d{4})/, '($1) $2-$3');
  return d.replace(/(\d{2})(\d{4})(\d{4})/, '($1) $2-$3');
}

export function formatCurrency(cents: number): string {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(cents / 100);
}

const TZ = 'America/Sao_Paulo';

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

export function formatDate(date: string | Date): string {
  // A date-only value (birth date, note date) is a calendar day, not an instant: `new Date()`
  // would read it as UTC midnight and São Paulo would show the day before.
  const m = typeof date === 'string' ? DATE_ONLY.exec(date) : null;
  if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  return new Intl.DateTimeFormat('pt-BR', { timeZone: TZ }).format(new Date(date));
}

/** The São Paulo calendar day containing `now`, as FHIR search bounds: `ge` start, `lt` end.
 *  Brazil has had no daylight saving time since 2019, so the offset is fixed. */
export function saoPauloDayBounds(now: Date = new Date()): { start: string; end: string } {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(now);
  const next = new Date(`${day}T00:00:00-03:00`);
  next.setUTCDate(next.getUTCDate() + 1);
  const nextDay = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(next);
  return { start: `${day}T00:00:00-03:00`, end: `${nextDay}T00:00:00-03:00` };
}

export function formatDateTime(date: string | Date): string {
  return new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: TZ }).format(new Date(date));
}

export function formatTime(date: string | Date): string {
  return new Intl.DateTimeFormat('pt-BR', { timeStyle: 'short', timeZone: TZ }).format(new Date(date));
}
