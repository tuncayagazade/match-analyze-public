import { loadEnv, providerKeys } from "@match-analyze/config";

const env = loadEnv();

type GeocodeResult = {
  name?: string;
  lat?: number;
  lon?: number;
  country?: string;
};

type WeatherResult = {
  weather?: Array<{ description?: string }>;
  main?: { temp?: number; humidity?: number };
  wind?: { speed?: number };
  rain?: { "1h"?: number; "3h"?: number };
  snow?: { "1h"?: number; "3h"?: number };
};

export type NormalizedWeather = {
  provider: string;
  summary: string | null;
  temperatureC: number | null;
  windSpeedMps: number | null;
  humidityPct: number | null;
  precipitationMm: number | null;
  venueLatitude: number | null;
  venueLongitude: number | null;
  venueCountry: string | null;
  capturedAt: Date;
};

export class OpenWeatherClient {
  async fetchCurrentWeather(city: string | null, country: string | null) {
    if (!env.OPENWEATHERMAP_KEY || !city) {
      return null;
    }

    const geocode = await this.request<GeocodeResult[]>(
      `/geo/1.0/direct?q=${encodeURIComponent([city, country].filter(Boolean).join(","))}&limit=1`
    );
    const location = geocode[0];
    if (location?.lat == null || location?.lon == null) {
      return null;
    }

    const weather = await this.request<WeatherResult>(
      `/data/2.5/weather?lat=${location.lat}&lon=${location.lon}&units=metric`
    );

    return {
      provider: providerKeys.openWeatherMap,
      summary: weather.weather?.[0]?.description ?? null,
      temperatureC: weather.main?.temp ?? null,
      windSpeedMps: weather.wind?.speed ?? null,
      humidityPct: weather.main?.humidity ?? null,
      precipitationMm:
        weather.rain?.["1h"] ??
        weather.rain?.["3h"] ??
        weather.snow?.["1h"] ??
        weather.snow?.["3h"] ??
        null,
      venueLatitude: location.lat,
      venueLongitude: location.lon,
      venueCountry: location.country ?? country ?? null,
      capturedAt: new Date()
    } satisfies NormalizedWeather;
  }

  private async request<T>(path: string) {
    const url = new URL(path, env.OPENWEATHERMAP_BASE_URL);
    url.searchParams.set("appid", env.OPENWEATHERMAP_KEY ?? "");

    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`OpenWeatherMap request failed: ${response.status} ${response.statusText}`);
    }

    return (await response.json()) as T;
  }
}
