# Weather source for the pre-flight check (`F-146-T01`)

Status: agent decision (`2026-12-09`), cheap to change before `F-146-T02` is built. Scope: `F-146`.

NERV has no weather source today: no weather code in `src/`, and Grover and Hobo expose none. The pre-flight check needs wind, gusts, rain probability and temperature for one point and one day.

## The two free sources

Both providers' pages were read on 2026-12-09.

| | Open-Meteo | MET Norway (api.met.no) |
|---|---|---|
| Key | None for the free API | None |
| Use allowed | Non-commercial only on the free API; commercial use needs a paid plan | Open data; the terms read do not limit it to non-commercial use |
| Limits | Under 10 000 calls a day, 5 000 an hour, 600 a minute (300 000 a month in the plan table), per IP and per application | Total traffic under 20 requests a second; the same request no more than every 30 min in the Nordics, every 3 h elsewhere, and never before `Expires` |
| Client rules | None about caching or identification | An identifying User-Agent is required (generic or random strings are refused with 403); coordinates have at most 4 decimals; cache with `If-Modified-Since` |
| Attribution | CC BY 4.0 | CC BY 4.0; "Yr" may not appear in the service's name |
| Hourly fields | `wind_speed_10m`, `wind_gusts_10m`, `precipitation_probability`, `temperature_2m` | Wind and temperature in `/compact`; whether gusts and rain probability are in `/complete` was not confirmed (they are on the datamodel page, not read) |
| Horizon | Up to 16 days (7 by default) | 9 days |

## Choice

**Open-Meteo**. NERV is one owner's personal agent with no subscription and no advertising, which is non-commercial use. One call a day per spot, cached, stays far under the limits. It names all four fields the check needs, needs no key and no identifying header. MET Norway is the fallback, if Open-Meteo's terms change or the agency ever becomes commercial. Moving to it costs an identifying User-Agent (a generic product name and the repository URL, never the owner's address), the stricter cache rules, and confirming the gust and rain-probability fields.

## Where the call lives

The call lives in a NERV read tool, `weather.forecast`, not in an MCP server. It is one HTTPS GET with no account. A NERV tool keeps it under Casper's effect rules and the tool grant, and Grover and Hobo have no weather to offer. The tool has these properties:

- **Effect `read`, with network**, and it says so in the tool listing.
- **Off by default.** It runs only after the owner turns it on, and never for a request kept local-only.
- **One cached answer per rounded spot and day**, about 1 h old at most. A sortie never calls it twice for one spot.
- **Attribution.** The forecast line names its source ("Weather data by Open-Meteo.com, CC BY 4.0") wherever it is shown.

## Privacy cost

The call sends the spot's coordinates to a third party. NERV rounds them to 2 decimals (about 1 km) before sending, so the provider learns the area, not the field. Nothing else is sent: no name, no sortie text, no key.

## Where the spot comes from

1. Coordinates given in the request ("a 45.43, 12.33 domani").
2. Otherwise, a flying spot the owner saved in FPVBuddy or Hobo, read over their MCP tools by name ("al campo di sempre").
3. Otherwise, no forecast: the checklist says "meteo non disponibile" and names what is missing. NERV never guesses a spot.

## Words

| | Italian | English |
|---|---|---|
| Wind | vento | wind |
| Gusts | raffiche | gusts |
| Rain probability | pioggia | rain |
| Temperature | temperatura | temperature |

A forecast line reads, for example, "vento 12 km/h, raffiche 25 km/h, pioggia 10 %, temperatura 8 °C" or "wind 12 km/h, gusts 25 km/h, rain 10 %, temperature 8 °C". Units are km/h, %, and °C.

## Outcome

A free source meets the need, so `F-146-T02` stays planned with this page as its input.

## Built (`F-146-T02`, 2026-12-15)

`weather.forecast` (`src/weather.ts`) is a read tool in its own module, **Weather** (`packs.weather`), which starts off: Misato is offered it only after `nerv modules on weather` (or `"packs": {"weather": true}` in `config.json`). Its network use: one HTTPS GET to `https://api.open-meteo.com/v1/forecast` with the spot rounded to 2 decimals, the day, the four daily maxima (`wind_speed_10m_max`, `wind_gusts_10m_max`, `precipitation_probability_max`, `temperature_2m_max`) and `timezone=auto`; nothing else, no key, no header of its own, a 10 s time limit. It refuses coordinates out of range and a day before today or more than 15 days ahead before sending anything, keeps one answer per rounded spot, day and language for an hour, and answers `available: false` with "meteo non disponibile" / "weather not available" when the source is down or its answer lacks a field. Each answer carries the attribution line. The spot comes from the request for now; saved FPVBuddy or Hobo spots wait on their MCP tools. Daily maxima rather than hourly values: an assumption, cheap to change, since a pre-flight check cares about the day's worst wind and rain.
