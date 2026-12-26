export interface Prefs { theme: 'system' | 'light' | 'dark'; sound: boolean; awake: boolean; readEarly: boolean }
export const prefs: Prefs = { theme: 'system', sound: true, awake: true, readEarly: true };

export async function loadPrefs() {
  const s = await chrome.storage.local.get(Object.keys(prefs));
  if (s.theme === 'light' || s.theme === 'dark') prefs.theme = s.theme;
  for (const k of ['sound', 'awake', 'readEarly'] as const) if (typeof s[k] === 'boolean') prefs[k] = s[k];
}
export function setPref<K extends keyof Prefs>(key: K, value: Prefs[K]) {
  prefs[key] = value;
  void chrome.storage.local.set({ [key]: value });
}

let audio: AudioContext | undefined;
/** Two short notes: rising when finished, falling when an answer is needed. */
export function chime(kind: 'ask' | 'done') {
  if (!prefs.sound) return;
  try {
    audio ??= new AudioContext();
    void audio.resume();
    const notes = kind === 'done' ? [523, 784] : [660, 494];
    notes.forEach((f, i) => {
      const t = audio!.currentTime + i * 0.18, o = audio!.createOscillator(), g = audio!.createGain();
      o.frequency.value = f; o.connect(g).connect(audio!.destination);
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.18, t + 0.02); g.gain.exponentialRampToValueAtTime(0.001, t + 0.4);
      o.start(t); o.stop(t + 0.42);
    });
  } catch { /* Sound is optional. */ }
}

let holds = 0;
/** Stops the computer from sleeping until the returned function is called. */
export function stayAwake(): () => void {
  if (!prefs.awake) return () => {};
  holds++;
  chrome.power?.requestKeepAwake('display');
  let held = true;
  return () => { if (held) { held = false; if (--holds === 0) chrome.power?.releaseKeepAwake(); } };
}
