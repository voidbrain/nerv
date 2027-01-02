/**
 * F-146-T02: weather.forecast, one day's forecast for one spot from Open-Meteo (docs/decisions/weather-source.md).
 * A read with network: it sends only the spot rounded to 2 decimals (about 1 km) and the day; one answer per rounded
 * spot and day is kept for an hour. A source that is down or answers something else gives "meteo non disponibile",
 * never a guess. The weather pack keeps it off until the owner turns it on. Plain TypeScript; the fetch is injected.
 */
import { localClock } from './brief.ts';
import { underTestRunner } from './slicer.ts';
import type { PackManifest } from './packs.ts';

/** Open-Meteo's longest forecast, today included. */
export const FORECAST_DAYS = 16;
const CACHE_MS = 60 * 60_000;
const TIMEOUT_MS = 10_000;
export const WEATHER_SOURCE = 'Weather data by Open-Meteo.com, CC BY 4.0';

export type DayForecast =
  | {
      available: true;
      date: string;
      wind: number;
      gusts: number;
      rain: number;
      temperature: number;
      line: string;
      source: string;
    }
  | { available: false; date: string; line: string; source: string };

const WORDS = {
  en: { wind: 'wind', gusts: 'gusts', rain: 'rain', temperature: 'temperature', none: 'weather not available' },
  it: { wind: 'vento', gusts: 'raffiche', rain: 'pioggia', temperature: 'temperatura', none: 'meteo non disponibile' },
};

export const weatherPackManifest: PackManifest = {
  id: 'weather',
  name: 'Weather',
  defaultOff: true,
  tools: ['weather.forecast'],
  tables: [],
  chatPhrases: [],
  telegramCaptions: [],
  dashboardPanels: [],
};

function defaultFetch(): typeof fetch {
  // A test never calls the real service.
  if (underTestRunner()) throw new Error('A test must inject the weather fetch: the default one calls Open-Meteo.');
  return fetch;
}

const DAILY = ['wind_speed_10m_max', 'wind_gusts_10m_max', 'precipitation_probability_max', 'temperature_2m_max'];

export class WeatherForecast {
  private readonly cache = new Map<string, { at: number; value: DayForecast }>();
  private readonly fetchFn: () => typeof fetch;
  private readonly now: () => Date;
  constructor(options: { fetch?: typeof fetch; now?: () => Date } = {}) {
    this.fetchFn = options.fetch ? () => options.fetch! : defaultFetch;
    this.now = options.now ?? (() => new Date());
  }
  /** Validates first: nothing is sent for coordinates out of range or a day outside today … today + 15. */
  async read(args: Record<string, unknown>, timeZone: string, language: 'en' | 'it'): Promise<DayForecast> {
    if (Object.keys(args).some((k) => !['lat', 'lon', 'date'].includes(k)))
      throw new Error('Arguments allowed: lat, lon, date.');
    const { lat, lon, date } = args;
    if (typeof lat !== 'number' || !Number.isFinite(lat) || lat < -90 || lat > 90)
      throw new Error('lat must be a number from -90 to 90.');
    if (typeof lon !== 'number' || !Number.isFinite(lon) || lon < -180 || lon > 180)
      throw new Error('lon must be a number from -180 to 180.');
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`)))
      throw new Error('date must be a day as YYYY-MM-DD.');
    const now = this.now();
    const today = localClock(now, timeZone).date;
    const ahead = (Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000;
    if (ahead < 0 || ahead >= FORECAST_DAYS)
      throw new Error(`date must be from today (${today}) to ${FORECAST_DAYS - 1} days ahead.`);
    const spot = `${lat.toFixed(2)},${lon.toFixed(2)}`;
    const key = `${spot},${date},${language}`;
    const hit = this.cache.get(key);
    if (hit && now.getTime() - hit.at < CACHE_MS) return hit.value;
    const w = WORDS[language];
    const unavailable: DayForecast = { available: false, date, line: w.none, source: WEATHER_SOURCE };
    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(2)}&longitude=${lon.toFixed(2)}` +
      `&daily=${DAILY.join(',')}&timezone=auto&start_date=${date}&end_date=${date}`;
    let body: unknown;
    try {
      const res = await this.fetchFn()(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) return unavailable;
      body = await res.json();
    } catch {
      return unavailable;
    }
    const daily = (body as { daily?: Record<string, unknown> } | null)?.daily;
    const value = (field: string) => {
      const list = daily?.[field];
      const v = Array.isArray(list) && daily?.time && (daily.time as unknown[])[0] === date ? list[0] : undefined;
      return typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : undefined;
    };
    const [wind, gusts, rain, temperature] = DAILY.map(value);
    if (wind === undefined || gusts === undefined || rain === undefined || temperature === undefined)
      return unavailable;
    const forecast: DayForecast = {
      available: true,
      date,
      wind,
      gusts,
      rain,
      temperature,
      line: `${w.wind} ${wind} km/h, ${w.gusts} ${gusts} km/h, ${w.rain} ${rain} %, ${w.temperature} ${temperature} °C`,
      source: WEATHER_SOURCE,
    };
    this.cache.set(key, { at: now.getTime(), value: forecast });
    return forecast;
  }
}
