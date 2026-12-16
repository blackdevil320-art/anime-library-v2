const ENDPOINT = "https://graphql.anilist.co";
const CACHE_PREFIX = "anime-library:anilist:";
const DEFAULT_TTL = 10 * 60 * 1000;
const memoryCache = new Map();

export const ANILIST_URL = "https://anilist.co";

const MEDIA_CARD = `
fragment MediaCard on Media {
  id
  title { romaji english native }
  coverImage { extraLarge large color }
  bannerImage
  description(asHtml: false)
  averageScore
  format
  status
  season
  seasonYear
  episodes
  duration
  genres
  popularity
  trailer { id site thumbnail }
  nextAiringEpisode { episode airingAt timeUntilAiring }
}
`;

function hashString(str) {
  let hash = 5381;
  for (let i = 0; i < str.length; i += 1) {
    hash = ((hash << 5) + hash + str.charCodeAt(i)) | 0;
  }
  return (hash >>> 0).toString(36);
}

function readCache(key) {
  const now = Date.now();
  const inMemory = memoryCache.get(key);
  if (inMemory) {
    if (inMemory.exp > now) return inMemory.data;
    memoryCache.delete(key);
  }
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const entry = JSON.parse(raw);
    if (!entry || !entry.exp || entry.exp <= now) {
      sessionStorage.removeItem(key);
      return null;
    }
    memoryCache.set(key, entry);
    return entry.data;
  } catch {
    return null;
  }
}

function writeCache(key, data, ttl) {
  const entry = { exp: Date.now() + ttl, data };
  memoryCache.set(key, entry);
  try {
    sessionStorage.setItem(key, JSON.stringify(entry));
  } catch {
    /* storage full or unavailable — memory cache still works */
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function request(query, variables, retriesLeft = 1) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query, variables }),
      signal: controller.signal,
    });

    if (response.status === 429 && retriesLeft > 0) {
      const reset = Number(response.headers.get("X-RateLimit-Reset")) || 8;
      await sleep(Math.min(Math.max(reset, 1), 8) * 1000);
      return request(query, variables, retriesLeft - 1);
    }

    if (!response.ok) {
      throw new Error(`AniList request failed (${response.status}). Please try again.`);
    }

    const json = await response.json();
    if (json.errors && json.errors.length) {
      throw new Error(json.errors[0].message || "AniList returned an error.");
    }
    return json.data;
  } catch (error) {
    if (error.name === "AbortError") {
      throw new Error("The request timed out. Check your connection and try again.");
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function gql(query, variables = {}, { ttl = DEFAULT_TTL } = {}) {
  if (ttl <= 0) return request(query, variables);

  const key = CACHE_PREFIX + hashString(query + JSON.stringify(variables));
  const cached = readCache(key);
  if (cached) return cached;

  const data = await request(query, variables);
  writeCache(key, data, ttl);
  return data;
}

export function currentSeason(date = new Date()) {
  const month = date.getMonth();
  const season = month < 3 ? "WINTER" : month < 6 ? "SPRING" : month < 9 ? "SUMMER" : "FALL";
  return { season, year: date.getFullYear() };
}

export async function getHome() {
  const { season, year } = currentSeason();
  const query = `
    query Home($season: MediaSeason, $year: Int) {
      trending: Page(page: 1, perPage: 14) {
        media(type: ANIME, sort: TRENDING_DESC, isAdult: false) { ...MediaCard }
      }
      seasonal: Page(page: 1, perPage: 14) {
        media(type: ANIME, season: $season, seasonYear: $year, sort: POPULARITY_DESC, isAdult: false) { ...MediaCard }
      }
      top: Page(page: 1, perPage: 14) {
        media(type: ANIME, sort: SCORE_DESC, isAdult: false) { ...MediaCard }
      }
      upcoming: Page(page: 1, perPage: 14) {
        media(type: ANIME, status: NOT_YET_RELEASED, sort: POPULARITY_DESC, isAdult: false) { ...MediaCard }
      }
    }
    ${MEDIA_CARD}
  `;
  const data = await gql(query, { season, year });
  return {
    season,
    year,
    trending: data.trending.media,
    seasonal: data.seasonal.media,
    top: data.top.media,
    upcoming: data.upcoming.media,
  };
}

export async function searchAnime(term, perPage = 8) {
  const query = `
    query Search($search: String, $perPage: Int) {
      Page(page: 1, perPage: $perPage) {
        media(type: ANIME, search: $search, sort: SEARCH_MATCH, isAdult: false) { ...MediaCard }
      }
    }
    ${MEDIA_CARD}
  `;
  const data = await gql(query, { search: term, perPage }, { ttl: 5 * 60 * 1000 });
  return data.Page.media;
}

export async function browseAnime(options = {}) {
  const {
    page = 1,
    perPage = 24,
    search = "",
    genre = "",
    year = "",
    season = "",
    format = "",
    status = "",
    sort = "POPULARITY_DESC",
  } = options;

  const query = `
    query Browse(
      $page: Int,
      $perPage: Int,
      $search: String,
      $genre: [String],
      $year: Int,
      $season: MediaSeason,
      $format: [MediaFormat],
      $status: [MediaStatus],
      $sort: [MediaSort]
    ) {
      Page(page: $page, perPage: $perPage) {
        pageInfo { total currentPage lastPage hasNextPage perPage }
        media(
          type: ANIME,
          search: $search,
          genre_in: $genre,
          seasonYear: $year,
          season: $season,
          format_in: $format,
          status_in: $status,
          sort: $sort,
          isAdult: false
        ) { ...MediaCard }
      }
    }
    ${MEDIA_CARD}
  `;

  const variables = {
    page,
    perPage,
    search: search || undefined,
    genre: genre ? [genre] : undefined,
    year: year ? Number(year) : undefined,
    season: season || undefined,
    format: format ? [format] : undefined,
    status: status ? [status] : undefined,
    sort: [sort],
  };

  const data = await gql(query, variables, { ttl: 5 * 60 * 1000 });
  return data.Page;
}

export async function getCollectionPreviews(defs = []) {
  if (!defs.length) return [];

  const params = defs
    .map(
      (_, index) =>
        `$genre${index}: [String], $format${index}: [MediaFormat], $sort${index}: [MediaSort]`
    )
    .join(", ");
  const blocks = defs
    .map(
      (_, index) => `
      c${index}: Page(page: 1, perPage: 4) {
        media(
          type: ANIME,
          genre_in: $genre${index},
          format_in: $format${index},
          sort: $sort${index},
          isAdult: false
        ) { ...MediaCard }
      }`
    )
    .join("\n");
  const variables = {};
  defs.forEach((def, index) => {
    variables[`genre${index}`] = def.genre ? [def.genre] : undefined;
    variables[`format${index}`] = def.format ? [def.format] : undefined;
    variables[`sort${index}`] = [def.sort || "POPULARITY_DESC"];
  });

  const query = `
    query Collections(${params}) {
      ${blocks}
    }
    ${MEDIA_CARD}
  `;

  const data = await gql(query, variables, { ttl: 10 * 60 * 1000 });
  return defs.map((def, index) => {
    const media = data?.[`c${index}`]?.media || [];
    return {
      ...def,
      media,
      covers: media
        .map((item) => item.coverImage?.extraLarge || item.coverImage?.large)
        .filter(Boolean),
    };
  });
}

export async function getAnime(id) {
  const query = `
    query Anime($id: Int) {
      Media(id: $id, type: ANIME) {
        ...MediaCard
        meanScore
        favourites
        source
        countryOfOrigin
        startDate { year month day }
        endDate { year month day }
        studios(isMain: true) { nodes { id name } }
        externalLinks { id site url type }
        streamingEpisodes { title thumbnail url site }
        characters(page: 1, perPage: 10, sort: [ROLE, RELEVANCE, ID]) {
          nodes { id name { full } image { large } }
        }
        recommendations(perPage: 12, sort: RATING_DESC) {
          nodes {
            mediaRecommendation {
              id
              title { romaji english native }
              coverImage { extraLarge large color }
              format
              averageScore
              seasonYear
              episodes
            }
          }
        }
        relations {
          edges {
            relationType
            node {
              id
              type
              title { romaji english native }
              coverImage { extraLarge large color }
              format
              averageScore
              seasonYear
              episodes
            }
          }
        }
        tags { name rank isGeneralSpoiler }
        rankings { rank type allTime season year }
      }
    }
    ${MEDIA_CARD}
  `;
  const data = await gql(query, { id: Number(id) });
  return data.Media;
}

export async function getRandomAnimeId() {
  const page = 1 + Math.floor(Math.random() * 10);
  const query = `
    query Random($page: Int) {
      Page(page: $page, perPage: 1) {
        media(type: ANIME, sort: POPULARITY_DESC, isAdult: false) { id }
      }
    }
  `;
  const data = await gql(query, { page }, { ttl: 0 });
  const media = data.Page.media[0];
  if (!media) throw new Error("No anime found. Try again.");
  return media.id;
}
