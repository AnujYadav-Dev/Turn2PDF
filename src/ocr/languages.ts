import { getLanguage, saveLanguage } from '../store/db';

export const LANGUAGES: { code: string; name: string; bundled?: boolean }[] = [
  { code: 'eng', name: 'English', bundled: true },
  { code: 'hin', name: 'Hindi' },
  { code: 'fra', name: 'French' },
  { code: 'deu', name: 'German' },
  { code: 'spa', name: 'Spanish' },
];
export const LANGUAGE_HOST = 'cdn.jsdelivr.net';

export const languageName = (code: string) => LANGUAGES.find((l) => l.code === code)?.name ?? code;

export async function languageReady(code: string): Promise<boolean> {
  return !!LANGUAGES.find((l) => l.code === code)?.bundled || !!(await getLanguage(code));
}

/** Downloads recognition data for one language. Call only after the user agrees. */
export async function downloadLanguage(code: string): Promise<void> {
  if (!LANGUAGES.some((l) => l.code === code)) throw new Error('This language is not supported.');
  const res = await fetch(`https://${LANGUAGE_HOST}/npm/@tesseract.js-data/${code}@1.0.0/4.0.0_best_int/${code}.traineddata.gz`, { credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (!res.ok || !res.body) throw new Error(`The language file could not be downloaded (error ${res.status}).`);
  const data = new Uint8Array(await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  if (data.length < 100_000) throw new Error('The language file is incomplete. Try again.');
  await saveLanguage(code, data);
}
