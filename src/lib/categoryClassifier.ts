/**
 * Post-fetch heuristic category classifier for Google Places results.
 *
 * Google Nearby Search only exposes a fixed place-type taxonomy (e.g.
 * `restaurant`, `cafe`, `bakery`). Categories like "dessert" or "street food"
 * don't exist as Google types, so many places that serve desserts or street
 * food are returned as a generic `restaurant` with no actionable type.
 *
 * This module enriches the category array returned by the type-based mapper by
 * scanning the place's `displayName`, `types[]` and optional
 * `editorialSummary` against a set of per-category keyword / regex signals.
 *
 * Design principles:
 * - Zero additional API calls — runs entirely on the already-fetched pool.
 * - Additive only — never removes categories assigned by the type mapper.
 * - Malaysian-food-aware — includes common Malay, Chinese-MY, Indian-MY and
 *   hawker-style food terms.
 * - Deterministic — same inputs always produce the same output.
 */

import type { CategoryConfidence, FoodCategory, Restaurant } from '@/types';
import { EVIDENCE_RANK, mergeCategoryEvidence } from '@/lib/categoryEvidence';

// ---------------------------------------------------------------------------
// Cuisine categories set — used for confidence scoring during enrichment
// ---------------------------------------------------------------------------

const CUISINE_CATEGORIES: ReadonlySet<FoodCategory> = new Set([
  'western', 'chinese', 'malay', 'indian', 'thai', 'japanese', 'korean',
  'cafe', 'bakery', 'dessert', 'seafood', 'vegetarian', 'breakfast',
  'chicken', 'beef', 'bubble-tea', 'pizza', 'fast-food', 'hotpot', 'bbq', 'brunch',
]);

// ---------------------------------------------------------------------------
// Signal map
// ---------------------------------------------------------------------------

export interface CategorySignals {
  /** Regex patterns matched against displayName.text (case-insensitive). */
  namePatterns: RegExp[];
  /** Google place types that imply this category. */
  googleTypes: string[];
}

/**
 * Mapping from each app FoodCategory to heuristic detection signals.
 *
 * Only categories that benefit from name-based detection are listed here.
 * Categories already well-served by the Google type mapper (e.g. `japanese`,
 * `korean`) are included with name patterns for extra recall — the classifier
 * deduplicates before returning.
 */
export const CATEGORY_SIGNALS: Partial<Record<FoodCategory, CategorySignals>> = {
  dessert: {
    namePatterns: [
      /dessert/i,
      /\b(?<!(?:carrot|fish|radish|turnip|rice)[\s-])cakes?\b/i,
      /\bcake[\s-]?(?:shop|house|studio)\b/i,
      /pastry/i,
      /ice[\s-]?cream/i,
      /gelato/i,
      /waffle/i,
      /churro/i,
      /cendol/i,
      /ais[\s-]?kacang/i,
      /\bsweets\b/i,
      /donut/i,
      /doughnut/i,
      /crepe/i,
      /\btarts?\b/i,
      /egg[\s-]?tart/i,
      /macaron/i,
      /brownie/i,
      /cheesecake/i,
      /pudding/i,
      /kuih/i,
      /onde[\s-]?onde/i,
      /pisang goreng/i,
      /apam balik/i,
      /bubur\s?(cha[\s-]?cha|pulut)/i,
      /pengat/i,
      /\bsagu\b/i,
      /bingsu/i,
      /pat(?:bingsu|bing[\s-]?su)/i,
      /kakigōri|kakigori/i,
      /mochi/i,
      /frozen[\s-]?yogurt/i,
      /froyo/i,
    ],
    googleTypes: [
      'bakery',
      'ice_cream_shop',
      'dessert_restaurant',
      'dessert_shop',
      'cake_shop',
      'pastry_shop',
      'donut_shop',
    ],
  },

  'street food': {
    namePatterns: [
      /street[\s-]?food/i,
      /hawker/i,
      /pasar[\s-]?malam/i,
      /gerai/i,
      /warung/i,
      /\bstall/i,
      /goreng/i,
      /satay/i,
      /sate\b/i,
      /rojak/i,
      /char[\s-]?k[uo]ey[\s-]?teow/i,
      /roti[\s-]?canai/i,
      /roti[\s-]?john/i,
      /lok[\s-]?lok/i,
      /ramly/i,
      /murtabak/i,
      /apam/i,
      /otak[\s-]?otak/i,
      /popiah/i,
      /curry[\s-]?puff/i,
      /karipap/i,
      /epok[\s-]?epok/i,
      /keropok[\s-]?lekor/i,
      /cakoi/i,
      /kuih/i,
      /pisang[\s-]?goreng/i,
      /ayam[\s-]?goreng/i,
      /nasi[\s-]?goreng/i,
      /mi[\s-]?goreng/i,
      /mee[\s-]?goreng/i,
      /putu[\s-]?(piring|bambu|mayam)/i,
      /bacang|ba[\s-]?zhang/i,
    ],
    googleTypes: ['meal_takeaway'],
  },

  bakery: {
    namePatterns: [
      /bakery/i,
      /\bbake(?:ry|ries|house|shop|s)?\b/i,
      /bread/i,
      /boulangerie/i,
      /patisserie/i,
      /\broti[\s-]?(?:boy|mum|bun|shop|house)\b/i,
    ],
    googleTypes: ['bakery', 'pastry_shop', 'cake_shop', 'bagel_shop'],
  },

  cafe: {
    namePatterns: [
      /\bcafe\b/i,
      /\bcafé\b/i,
      /coffee/i,
      /kopi\b/i,
      /kopitiam/i,
      /barista/i,
      /espresso/i,
      /\blatte\b/i,
    ],
    googleTypes: ['cafe', 'coffee_shop', 'coffee_stand', 'coffee_roastery'],
  },

  malay: {
    namePatterns: [
      /nasi[\s-]?lemak/i,
      /nasi[\s-]?kandar/i,
      /nasi[\s-]?kerabu/i,
      /nasi[\s-]?dagang/i,
      /nasi[\s-]?campur/i,
      /mamak/i,
      /rendang/i,
      /laksa/i,
      /asam[\s-]?pedas/i,
      /gulai/i,
      /masak[\s-]?lemak/i,
      /\bmelayu\b/i,
      /\bmalay\b/i,
      /kampung/i,
      /tom[\s-]?yam/i,
      /sup[\s-]?tulang/i,
      /ikan[\s-]?bakar/i,
      /curry[\s-]?mee/i,
      /mee[\s-]?rebus/i,
      /mee[\s-]?jawa/i,
      /mee[\s-]?kari/i,
      /roti[\s-]?canai/i,
      /nasi[\s-]?goreng/i,
      /mee[\s-]?goreng/i,
      /maggi[\s-]?goreng/i,
      /ayam[\s-]?penyet/i,
      /ayam[\s-]?percik/i,
      /lontong/i,
      /ketupat/i,
      /cendol/i,
      /rojak/i,
      /pasembur/i,
      /\bnasi\b/i,
    ],
    googleTypes: ['malaysian_restaurant'],
  },

  indian: {
    namePatterns: [
      /\bindian\b/i,
      /tandoori/i,
      /biryani/i,
      /naan\b/i,
      /chapati/i,
      /thali/i,
      /dosa/i,
      /idli/i,
      /masala/i,
      /curry[\s-]?leaf/i,
      /banana[\s-]?leaf/i,
      /tosai/i,
      /vadai/i,
      /paratha/i,
    ],
    googleTypes: ['indian_restaurant'],
  },

  chinese: {
    namePatterns: [
      /\bchinese\b/i,
      /dim[\s-]?sum/i,
      /wonton/i,
      /bak[\s-]?kut[\s-]?teh/i,
      /char[\s-]?siu/i,
      /roast[\s-]?duck/i,
      /claypot/i,
      /zi[\s-]?char/i,
      /chee[\s-]?cheong[\s-]?fun/i,
      /yong[\s-]?tau[\s-]?foo/i,
      /double[\s-]?boil/i,
      /herbal[\s-]?soup/i,
      /hokkien/i,
      /teochew/i,
      /cantonese/i,
      /hakka/i,
      /hainanese/i,
      /kopitiam/i,
    ],
    googleTypes: ['chinese_restaurant', 'dim_sum_restaurant', 'cantonese_restaurant', 'taiwanese_restaurant'],
  },

  japanese: {
    namePatterns: [
      /\bjapanese\b/i,
      /sushi/i,
      /ramen/i,
      /udon/i,
      /soba\b/i,
      /tempura/i,
      /izakaya/i,
      /yakiniku/i,
      /donburi/i,
      /katsu\b/i,
      /tonkatsu/i,
      /omakase/i,
      /takoyaki/i,
      /onigiri/i,
      /teriyaki/i,
    ],
    googleTypes: ['japanese_restaurant', 'sushi_restaurant', 'ramen_restaurant', 'japanese_izakaya_restaurant',
                  'japanese_curry_restaurant', 'tonkatsu_restaurant', 'yakiniku_restaurant', 'yakitori_restaurant'],
  },

  korean: {
    namePatterns: [
      /\bkorean\b/i,
      /bibimbap/i,
      /kimchi/i,
      /bulgogi/i,
      /tteokbokki/i,
      /dakgalbi/i,
      /samgyeopsal/i,
      /\bbbq\b.*korean/i,
      /korean.*\bbbq\b/i,
      /kimbap/i,
      /jjigae/i,
      /chimaek/i,
    ],
    googleTypes: ['korean_restaurant', 'korean_barbecue_restaurant'],
  },

  thai: {
    namePatterns: [
      /\bthai\b/i,
      /pad[\s-]?thai/i,
      /som[\s-]?tam/i,
      /green[\s-]?curry/i,
      /tom[\s-]?yum/i,
      /mango[\s-]?sticky/i,
      /basil[\s-]?chicken/i,
      /\bphad\b/i,
    ],
    googleTypes: ['thai_restaurant'],
  },

  western: {
    namePatterns: [
      /\bwestern\b/i,
      /burger/i,
      /pizza/i,
      /pasta/i,
      /steak/i,
      /grill/i,
      /bbq\b(?!.*korean)/i,
      /sandwich/i,
      /fish[\s-]?(?:and|&|n)[\s-]?chips/i,
    ],
    googleTypes: ['american_restaurant', 'western_restaurant', 'italian_restaurant', 'french_restaurant',
                  'pizza_restaurant', 'hamburger_restaurant', 'sandwich_shop',
                  'mediterranean_restaurant', 'mexican_restaurant', 'spanish_restaurant'],
  },

  seafood: {
    namePatterns: [
      /seafood/i,
      /\bikan\b/i,
      /\budang\b/i,
      /\bketam\b/i,
      /\bkepiting\b/i,
      /shell[\s-]?out/i,
      /lobster/i,
      /crab/i,
      /prawn/i,
      /shrimp/i,
      /oyster/i,
    ],
    googleTypes: ['seafood_restaurant'],
  },

  chicken: {
    namePatterns: [
      /\bchicken\b/i,
      /\bayam\b/i,
      /fried[\s-]?chicken/i,
      /\bkfc\b/i,
      /rotisserie/i,
      /chicken[\s-]?wings?\b/i,
      /\bwings?[\s-]?(?:stop|bar|house)\b/i,
    ],
    googleTypes: ['chicken_restaurant', 'chicken_wings_restaurant'],
  },

  beef: {
    namePatterns: [
      /\bbeef\b/i,
      /\bsteak\b/i,
      /\blembu\b/i,
      /wagyu/i,
    ],
    googleTypes: ['steak_house'],
  },

  vegetarian: {
    namePatterns: [
      /vegetarian/i,
      /\bvegan\b/i,
      /\bveggie\b/i,
      /plant[\s-]?based/i,
      /meat[\s-]?free/i,
    ],
    googleTypes: ['vegetarian_restaurant', 'vegan_restaurant'],
  },

  noodles: {
    namePatterns: [
      /noodle/i,
      /\bmee\b/i,
      /\bmi\b/i,
      /\bmie\b/i,
      /pan[\s-]?mee/i,
      /wanton[\s-]?mee/i,
      /curry[\s-]?mee/i,
      /prawn[\s-]?mee/i,
      /hokkien[\s-]?mee/i,
      /wan[\s-]?tan[\s-]?mee/i,
      /kolok[\s-]?mee/i,
      /sarawak[\s-]?laksa/i,
      /assam[\s-]?laksa/i,
      /curry[\s-]?laksa/i,
      /laksa/i,
      /kway[\s-]?teow/i,
      /kuey[\s-]?teow/i,
      /char[\s-]?k[uo]ey[\s-]?teow/i,
      /pho\b/i,
      /bihun/i,
      /bee[\s-]?hoon/i,
      /mee[\s-]?hoon/i,
      /mee[\s-]?goreng/i,
      /mi[\s-]?goreng/i,
      /mee[\s-]?rebus/i,
      /mee[\s-]?jawa/i,
      /mee[\s-]?kari/i,
      /lo[\s-]?mee/i,
      /yee[\s-]?mee/i,
      /maggi[\s-]?goreng/i,
      /mee[\s-]?sua/i,
      /ban[\s-]?mian/i,
    ],
    googleTypes: ['noodle_shop', 'chinese_noodle_restaurant'],
  },

  rice: {
    namePatterns: [
      /\brice\b/i,
      /\bnasi\b/i,
      /\bnasik\b/i,
      /biryani/i,
      /claypot[\s-]?rice/i,
      /chicken[\s-]?rice/i,
      /economy[\s-]?rice/i,
      /nasi[\s-]?lemak/i,
      /nasi[\s-]?kandar/i,
      /nasi[\s-]?goreng/i,
      /nasi[\s-]?campur/i,
      /nasi[\s-]?kerabu/i,
      /nasi[\s-]?dagang/i,
      /thunder[\s-]?rice/i,
      /mixed[\s-]?rice/i,
      /\bchap\b/i,
    ],
    googleTypes: [],
  },

  soup: {
    namePatterns: [
      /\bsoups?\b/i,
      /\b(?:ramen|laksa|soto|pho)\b/i,
      /phở/iu,
      /汤|湯/i,
      /\bsup\b/i,
      /bak[\s-]?kut[\s-]?teh/i,
      /herbal[\s-]?soup/i,
      /double[\s-]?boil/i,
      /tom[\s-]?yam/i,
      /tom[\s-]?yum/i,
      /sup[\s-]?tulang/i,
      /sup[\s-]?kambing/i,
    ],
    googleTypes: ['soup_restaurant', 'ramen_restaurant', 'pho_restaurant'],
  },

  breakfast: {
    namePatterns: [
      /breakfast/i,
      /\bsarapan\b/i,
      /morning/i,
    ],
    googleTypes: ['breakfast_restaurant'],
  },

  brunch: {
    namePatterns: [
      /brunch/i,
      /\bbrunchery\b/i,
    ],
    googleTypes: ['brunch_restaurant'],
  },

  'bubble-tea': {
    namePatterns: [
      /bubble[\s-]?tea/i,
      /boba/i,
      /\bmilk[\s-]?tea\b/i,
      /\btealive\b/i,
      /\bgong[\s-]?cha\b/i,
      /\btiger[\s-]?sugar\b/i,
      /\bkoi[\s-]?(?:th[eé]|cafe)(?![a-z])/i,
      /\bli[\s-]?ho\b/i,
      /\beach[\s-]?a[\s-]?cup\b/i,
      /\bcoco[\s-]?tea\b/i,
    ],
    googleTypes: [],
  },

  pizza: {
    namePatterns: [
      /pizza/i,
      /pizzeria/i,
      /\bdomino/i,
      /\bpizza[\s-]?hut\b/i,
    ],
    googleTypes: ['pizza_restaurant'],
  },

  'fast-food': {
    namePatterns: [
      /fast[\s-]?food/i,
      /\bmcdonald/i,
      /\bkfc\b/i,
      /\bburger[\s-]?king\b/i,
      /\bsubway\b/i,
      /\bwendy/i,
      /\btaco[\s-]?bell\b/i,
      /\bjollibee\b/i,
      /\bpopeyes\b/i,
      /\ba&w\b/i,
      /\bcarl'?s[\s-]?jr\b/i,
    ],
    googleTypes: ['fast_food_restaurant'],
  },

  hotpot: {
    namePatterns: [
      /hot[\s-]?pot/i,
      /steamboat/i,
      /\bshabu/i,
      /\bhaidilao\b/i,
      /\bsuki\b/i,
      /\bmala[\s-]?tang\b/i,
    ],
    googleTypes: ['hot_pot_restaurant'],
  },

  bbq: {
    namePatterns: [
      /\bbbq\b/i,
      /barbecue/i,
      /\bgrill(?:ed)?\b/i,
      /yakiniku/i,
      /\bsmoke[\s-]?house\b/i,
      /\bsamgyeopsal\b/i,
      /\bkbbq\b/i,
      /korean[\s-]?bbq/i,
    ],
    googleTypes: ['barbecue_restaurant'],
  },
};

// ---------------------------------------------------------------------------
// Classifier
// ---------------------------------------------------------------------------

export interface ClassifiablePlace {
  /** Display name from Google (displayName.text) */
  displayName?: string;
  /** Google place types array */
  types?: string[];
  /** Optional editorial summary / description text */
  editorialSummary?: string;
}

/**
 * Classify a Google place into app FoodCategory values using heuristic
 * signals.
 *
 * The function checks each category's signals against the place's name, types
 * and summary. All matching categories are returned (a place can be
 * multi-category). If nothing matches the function returns an empty array —
 * the caller is expected to merge this with any type-mapper results.
 */
export const classifyPlace = (place: ClassifiablePlace): FoodCategory[] => {
  const signals = classifyPlaceSignals(place);
  return [...new Set([...signals.byType, ...signals.byName, ...signals.bySummary])];
};

export interface PlaceSignalCategories {
  /** Categories whose Google types include one of the place's types. */
  byType: FoodCategory[];
  /** Categories whose name patterns match the display name. */
  byName: FoodCategory[];
  /** Categories matched only by the editorial summary (not by the name). */
  bySummary: FoodCategory[];
}

/** Categories implied by one Google place type, from the signal map. */
export const categoriesForGoogleType = (type: string): FoodCategory[] => (
  (Object.entries(CATEGORY_SIGNALS) as [FoodCategory, CategorySignals][])
    .filter(([, signals]) => signals.googleTypes.includes(type))
    .map(([category]) => category)
);

/** Text-pattern categories for a name or description. */
export const categoriesForText = (text: string | undefined): FoodCategory[] => {
  const value = (text ?? '').toLowerCase();
  if (!value.trim()) return [];
  return (Object.entries(CATEGORY_SIGNALS) as [FoodCategory, CategorySignals][])
    .filter(([, signals]) => signals.namePatterns.some((pattern) => pattern.test(value)))
    .map(([category]) => category);
};

/** Same signals as `classifyPlace`, kept apart so callers can weigh them differently. */
export const classifyPlaceSignals = (place: ClassifiablePlace): PlaceSignalCategories => {
  const byType = [...new Set((place.types ?? []).flatMap(categoriesForGoogleType))];
  const byName = categoriesForText(place.displayName);
  const bySummary = categoriesForText(place.editorialSummary).filter((category) => !byName.includes(category));
  return { byType, byName, bySummary };
};

/**
 * Merge type-mapper categories with heuristic-classified categories,
 * deduplicating and preserving order (type-mapper results first).
 *
 * Returns the merged array as-is — even if empty. The caller is responsible
 * for deciding how to handle unclassified restaurants (e.g. via
 * categoryConfidence scoring).
 */
export const mergeCategories = (
  typeMapperCategories: FoodCategory[],
  heuristicCategories: FoodCategory[]
): FoodCategory[] => {
  const seen = new Set<FoodCategory>(typeMapperCategories);
  const merged = [...typeMapperCategories];

  for (const cat of heuristicCategories) {
    if (!seen.has(cat)) {
      seen.add(cat);
      merged.push(cat);
    }
  }

  return merged;
};

/**
 * Re-classify a Restaurant's categories using the heuristic classifier,
 * and assign a categoryConfidence if missing.
 *
 * Useful for enriching cached restaurants that were normalised before the
 * classifier or confidence scoring existed. The function is idempotent —
 * running it on an already-enriched restaurant produces the same result.
 */
export const enrichRestaurantCategories = (restaurant: Restaurant): Restaurant => {
  const heuristic = classifyPlace({ displayName: restaurant.name });
  const enriched = mergeCategories(restaurant.category, heuristic);

  // Compute confidence for restaurants that don't have it yet (e.g. from cache)
  let confidence: CategoryConfidence | undefined = restaurant.categoryConfidence;
  if (!confidence) {
    const hasCuisine = enriched.some((c) => CUISINE_CATEGORIES.has(c));
    const heuristicHasCuisine = heuristic.some((c) => CUISINE_CATEGORIES.has(c));
    const originalHasCuisine = restaurant.category.some((c) => CUISINE_CATEGORIES.has(c));

    if (originalHasCuisine && heuristicHasCuisine) {
      confidence = 'medium'; // two signals but no primaryType → medium (not high)
    } else if (hasCuisine) {
      confidence = 'medium';
    } else {
      confidence = 'low';
    }
  }

  // Fast-path: skip object allocation when nothing changed.
  const categoriesChanged = !(
    enriched.length === restaurant.category.length &&
    enriched.every((c, i) => c === restaurant.category[i])
  );
  const confidenceChanged = confidence !== restaurant.categoryConfidence;
  const evidenceChanged = Boolean(restaurant.categoryEvidence)
    && heuristic.some((category) => !restaurant.categoryEvidence?.[category]
      || EVIDENCE_RANK[restaurant.categoryEvidence[category]!] < EVIDENCE_RANK.medium);

  if (!categoriesChanged && !confidenceChanged && !evidenceChanged) {
    return restaurant;
  }

  return {
    ...restaurant,
    category: categoriesChanged ? enriched : restaurant.category,
    categoryConfidence: confidence,
    ...(restaurant.categoryEvidence
      ? { categoryEvidence: mergeCategoryEvidence(restaurant.categoryEvidence, heuristic, 'medium') }
      : {}),
  };
};

/**
 * Batch-enrich an array of restaurants.  Returns a new array only if at
 * least one restaurant was modified; otherwise returns the original reference
 * so React memoisation short-circuits.
 */
export const enrichRestaurantListCategories = (
  restaurants: Restaurant[]
): Restaurant[] => {
  let changed = false;
  const result = restaurants.map((r) => {
    const enriched = enrichRestaurantCategories(r);
    if (enriched !== r) changed = true;
    return enriched;
  });
  return changed ? result : restaurants;
};
