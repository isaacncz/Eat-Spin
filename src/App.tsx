import { ConfirmationDialog } from '@/components/ConfirmationDialog';
import { useConfirmation } from '@/hooks/useConfirmation';
import { ListSharingDialog } from '@/components/ListSharingDialog';
import { sharedRestaurants } from '@/lib/sharedLists';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';

import { trackEvent } from '@/lib/analytics';
import { APP_FEATURES } from '@/lib/featureFlags';
import { useSearchDestination } from '@/hooks/useSearchDestination';
import { filterMallRestaurants } from '@/lib/mallSearch';
import { nextWiderRadius, type SearchRadius } from '@/lib/searchDestination';
import { useLocation } from '@/hooks/useLocation';
import { useNearbyRestaurants } from '@/hooks/useNearbyRestaurants';
import { useTextSearch } from '@/hooks/useTextSearch';
import { useSpinTracker } from '@/hooks/useSpinTracker';
import { useFirebaseGroupRoom, GROUP_ROOM_NAME_MAX_LENGTH } from '@/hooks/useFirebaseGroupRoom';
import { GroupRoomListEditor } from '@/components/GroupRoomListEditor';
import { GroupNearbyFill } from '@/components/GroupNearbyFill';
import { roomPlaceIdMap, type RoomNearbyPlace } from '@/lib/groupNearbyPlaces';
import { GroupResultActions } from '@/components/GroupResultActions';
import { usePwaInstallPrompt } from '@/hooks/usePwaInstallPrompt';
import { usePlacesBudget } from '@/hooks/usePlacesBudget';
import { useGame } from '@/hooks/useGame';
import { getRarity, getRarityMultiplier, RARITY_LABEL, type Rarity } from '@/lib/rarity';
import { buildLetsGoReward, type LetsGoReward } from '@/lib/letsGoReward';
import { getMapsUrl } from '@/lib/maps';
import type { QuestEvent } from '@/lib/quests';
import { getSuggestedManualListName, useManualLists } from '@/hooks/useManualLists';
import { useSpinChallenge } from '@/hooks/useSpinChallenge';
import { useDiscoverFeed } from '@/hooks/useDiscoverFeed';
import type { FoodCategory, ManualListMealTime, MealTime, Restaurant } from '@/types';
import { restaurants as localRestaurants } from '@/data/restaurants';
import {
  AUTO_SPIN_MINUTES_UNTIL_CLOSE_CUTOFF,
  enhancedFilterRestaurants,
  findNearbyFavourites,
} from '@/lib/restaurantUtils';
import { getCurrentMealTime } from '@/lib/utils';
import { RouletteWheel, type RouletteWheelHandle } from '@/components/RouletteWheel';
import { SpinScreen } from '@/components/SpinScreen';
import { RoundReview } from '@/components/RoundReview';
import { PwaInstallBanner } from '@/components/PwaInstallBanner';
import { SubscriptionModal } from '@/components/SubscriptionModal';
import { SpinLimitWarning } from '@/components/SpinLimitWarning';
import { BottomNav } from '@/components/BottomNav';
import { getInitialAppTab, getSpinMode, getTabAnalyticsName, type AppTab } from '@/lib/appTabs';
import type { FoodMood } from '@/lib/foodMoods';
import { SPIN_SCREEN_WHEEL_SIZE } from '@/lib/spinLayout';
import { applyServesFilters, SERVES_FILTERS, type ServesFilterId } from '@/lib/servesFilters';
import { getTimeOfDayFilters } from '@/lib/timeOfDayDefaults';
import { GroupScreen } from '@/screens/GroupScreen';
import { ListTools } from '@/screens/ListTools';
import { drawWheel, shuffleOrder } from '@/lib/wheelChoices';
import { ListScreen } from '@/screens/ListScreen';
import { MeScreen } from '@/screens/MeScreen';
import { rankMostVisited } from '@/lib/placeVisits';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Toaster } from '@/components/ui/sonner';
import { useFavourites } from '@/hooks/useFavourites';
import { useFeedbackPrompt } from '@/hooks/useFeedbackPrompt';
import { enqueueFeedback } from '@/lib/feedbackStore';
import { deriveFavouriteId } from '@/types/favourites';
import { shareCard } from '@/lib/shareCard';
import { FeedbackPrompt } from '@/components/FeedbackPrompt';
import { FirstRunOnboarding } from '@/components/FirstRunOnboarding';
import { toast } from 'sonner';
import './App.css';

type SpinTab = 'auto' | 'manual';

const SPIN_REJECTION_STORAGE_KEY = 'eatspin:spin-rejections';
const FIRST_RUN_ONBOARDING_SEEN_KEY = 'eatspin:first-run-onboarding-seen';
const GROUP_SPIN_REPLAY_WINDOW_MS = 30_000;
const SPIN_HISTORY_PREVIEW_COUNT = 8;
/** Estimate travel time from straight-line distance using road detour factor. */
const estimateTravelTime = (straightLineKm: number): string => {
  const roadKm = straightLineKm * 1.4;
  if (roadKm <= 1.2) {
    const minutes = Math.round((roadKm / 5) * 60);
    return `~${Math.max(1, minutes)} min walk`;
  }
  const minutes = Math.round((roadKm / 30) * 60);
  return `~${Math.max(1, minutes)} min drive`;
};

/** Switching tabs opens a new screen, so jump to its top. Re-tapping the active tab scrolls up smoothly. */
const scrollPageToTop = (smooth: boolean) => {
  if (typeof window === 'undefined') return;
  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  window.scrollTo({ top: 0, behavior: smooth && !prefersReducedMotion ? 'smooth' : 'instant' });
};

const hasSavedManualSelection = () => {
  try {
    return typeof window !== 'undefined' && Boolean(window.localStorage.getItem('eatspin:selected-manual-list-id'));
  } catch {
    return false;
  }
};

const createManualRestaurant = (name: string): Restaurant => {
  const now = Date.now();
  return {
    id: `manual-${now}-${Math.random().toString(36).slice(2, 8)}`,
    name,
    category: ['street food'],
    address: 'Your custom pick',
    coordinates: { lat: 0, lng: 0 },
    hours: {
      daily: { windows: [{ open: '00:00', close: '23:59' }] },
    },
    rating: 5,
    priceRange: '$$',
    description: 'Great choice. Your next food adventure starts here.',
  };
};

const getPreferredManualMealTime = (): ManualListMealTime => {
  const mealTime = getCurrentMealTime();
  return mealTime === 'none' ? null : mealTime;
};
const normalizeManualNames = (names: string[]) => (
  names
    .map((name) => name.trim())
    .filter(Boolean)
    .filter((name, index, list) => list.findIndex((entry) => entry.toLowerCase() === name.toLowerCase()) === index)
);

const formatRelativeSpinTime = (ageMs: number) => {
  const seconds = Math.max(0, Math.floor(ageMs / 1000));
  if (seconds < 10) return 'just now';
  if (seconds < 60) return `${seconds}s ago`;

  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;

  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
};

const formatAbsoluteSpinTime = (timestamp: number) =>
  new Date(timestamp).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

const formatAbsoluteSyncTime = (timestamp: number) =>
  new Date(timestamp).toLocaleString([], { hour: 'numeric', minute: '2-digit', month: 'short', day: 'numeric' });

const toDateKey = (timestamp: Date | string | number): string => {
  const date = new Date(timestamp);
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, '0');
  const day = `${date.getDate()}`.padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const formatSpinTimestamp = (timestamp: Date | string | number): string =>
  new Date(timestamp).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

const calculateCurrentSpinStreak = (timestamps: Array<Date | string | number>): number => {
  const uniqueDayKeys = Array.from(new Set(timestamps.map((value) => toDateKey(value))));
  if (uniqueDayKeys.length === 0) return 0;

  const availableDays = new Set(uniqueDayKeys);
  const cursor = new Date();
  cursor.setHours(0, 0, 0, 0);
  let streak = 0;

  while (availableDays.has(toDateKey(cursor))) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }

  return streak;
};

function App() {
  const { confirm, request: confirmation, answer: answerConfirmation, restoreFocus: restoreConfirmationFocus } = useConfirmation();
  // State management
  const [selectedCategories, setSelectedCategories] = useState<FoodCategory[]>([]);
  const [selectedPriceRanges, setSelectedPriceRanges] = useState<Restaurant['priceRange'][]>([]);
  const [isSpinning, setIsSpinning] = useState(false);
  const respinCountRef = useRef(0);
  const [showSubscription, setShowSubscription] = useState(false);
  const [showSpinLimitWarning, setShowSpinLimitWarning] = useState(false);
  const [currentMealTime, setCurrentMealTime] = useState<MealTime>('none');
  const [isPremium, setIsPremium] = useState(false);
  const wheelRef = useRef<RouletteWheelHandle>(null);
  const wheelQueue = useRef<string[]>([]);
  const seededWheelKeyRef = useRef('');
  const [wheelRestaurants, setWheelRestaurants] = useState<Restaurant[]>([]);
  const [roundRemovedRestaurantIds, setRoundRemovedRestaurantIds] = useState<string[]>([]);
  const [pendingAutoRemovalId, setPendingAutoRemovalId] = useState<string | null>(null);
  const [appTab, setAppTab] = useState<AppTab>(() => (
    getInitialAppTab(typeof window === 'undefined' ? '' : window.location.search)
  ));
  // Spin runs on nearby places ('auto'); My list, Group and Me work from the manual or room list.
  const activeTab: SpinTab = getSpinMode(appTab);
  const [autoWheelKey, setAutoWheelKey] = useState(0);
  const [showAllRoundRestaurants, setShowAllRoundRestaurants] = useState(false);
  const [showOnboarding, setShowOnboarding] = useState(() => {
    if (typeof window === 'undefined') return false;
    return !window.localStorage.getItem(FIRST_RUN_ONBOARDING_SEEN_KEY);
  });
  const [challengeJoinInput, setChallengeJoinInput] = useState('');
  const [uiNowMs, setUiNowMs] = useState(() => Date.now());
  const [, setSelectedMood] = useState<FoodMood | null>(null);
  const [activeServesFilters, setActiveServesFilters] = useState<ServesFilterId[]>(getTimeOfDayFilters);

  const [manualInput, setManualInput] = useState('');
  const [shareListOpen, setShareListOpen] = useState(false);
  const [incomingShareId, setIncomingShareId] = useState<string | null>(() => { const id = new URLSearchParams(window.location.search).get('list'); return id === '' ? 'invalid' : id; });
  const [importedListToSpin, setImportedListToSpin] = useState<string | null>(null);
  const {
    manualLists,
    selectedManualList,
    selectedManualListId,
    selectManualList,
    createNewManualList,
    importManualList,
    saveError: manualSaveError,
    retrySave: retryManualSave,
    duplicateSelectedList, exportBackup, previewBackup, importBackup, restoreDeletedList, restorePlaces,
    updateSelectedManualList,
    deleteManualList,
    selectDeterministicManualList,
  } = useManualLists();
  const [roomManualRestaurants, setRoomManualRestaurants] = useState<Restaurant[]>([]);
  const [isGroupSpinning, setIsGroupSpinning] = useState(false);
  const [revealedGroupEvent, setRevealedGroupEvent] = useState<string | null>(null);
  const completedGroupEventsRef = useRef(new Set<string>());
  const [manualWheelKey, setManualWheelKey] = useState(0);
  const [, setManualSpinResult] = useState<Restaurant | null>(null);
  const [listNameInput, setListNameInput] = useState('');
  const [listMealTimeInput, setListMealTimeInput] = useState<ManualListMealTime>(() => getPreferredManualMealTime());
  const [isEditingListDetails, setIsEditingListDetails] = useState(false);
  const [isCreatingNewList, setIsCreatingNewList] = useState(false);
  const [groupSpinNow, setGroupSpinNow] = useState(() => Date.now());
  // One radius (1/3/5/10 km) for current location and destinations alike. Each radius gets its
  // own focused 20-place pool from Google, cached separately — repeat visits cost nothing for 7 days.
  const destinationSearch = useSearchDestination();
  const fetchRadiusKm = destinationSearch.radiusKm;
  const mallPlaceId = destinationSearch.scope === 'inside' ? destinationSearch.destination?.mallPlaceId : undefined;
  const mallIdentity = useMemo(() => mallPlaceId && destinationSearch.destination?.address
    ? { placeId: mallPlaceId, label: destinationSearch.destination.label, address: destinationSearch.destination.address }
    : undefined, [mallPlaceId, destinationSearch.destination?.label, destinationSearch.destination?.address]);
  const autoLoadedMealTimeRef = useRef<ManualListMealTime>(null);
  const hasUserSelectedManualListRef = useRef(hasSavedManualSelection());

  const handleMoodSelect = useCallback((mood: FoodMood) => {
    setSelectedMood(mood);
    trackEvent('mood_selected', { mood });

    const moodToCategoriesMap: Record<FoodMood, FoodCategory[]> = {
      'quick-bite': ['street food', 'noodles', 'rice'],
      'treat-myself': ['western', 'japanese', 'korean'],
      'healthy': ['vegetarian', 'cafe'],
      'surprise-me': [],
    };

    const categories = moodToCategoriesMap[mood];
    setSelectedCategories(categories);

    if (mood === 'surprise-me') {
      setSelectedPriceRanges([]);
      setActiveServesFilters([]);
    }
  }, []);

  const handleToggleServesFilter = useCallback((id: ServesFilterId) => {
    setActiveServesFilters((prev) =>
      prev.includes(id) ? prev.filter((f) => f !== id) : [...prev, id],
    );
    trackEvent('serves_filter_toggle', { filter: id });
  }, []);

  // Custom hooks
  const { location, error: locationError, isLoading: locationLoading, requestLocation } = useLocation();
  // While a new fix is pending, do not search at the previous one: it can be far from the device now.
  const searchCenter = destinationSearch.needsMallSelection ? null : destinationSearch.destination?.coordinates ?? (locationLoading ? null : location);
  const searchIdentity = `${searchCenter?.lat},${searchCenter?.lng}|${fetchRadiusKm}|${destinationSearch.openNowOnly}|${mallPlaceId ?? 'around'}`;
  // A center change remounts the wheel and cancels its animation; release the parent spin lock too.
  useEffect(() => () => setIsSpinning(false), [searchIdentity]);
  const { spins, canSpin, recordSpin } = useSpinTracker();
  const placesBudget = usePlacesBudget();
  const game = useGame();
  const {
    favourites,
    isFavourite: isFavouriteCheck,
    getLastVisitedAt,
    getVisitCount,
    save: saveFavourite,
    remove: removeFavouriteEntry,
    restore: restoreFavouriteEntry,
    recordVisitAndSave,
    updateRating: updateFavouriteRating,
  } = useFavourites();
  const { pending: feedbackPending, dismiss: dismissFeedback } = useFeedbackPrompt();
  const {
    restaurants: nearbyRestaurants,
    isLoading: nearbyRestaurantsFetching,
    error: nearbyRestaurantsError,
    source: nearbyRestaurantsSource,
    shouldUseLocalFallback,
    lastSyncedAt: nearbyLastSyncedAt,
  } = useNearbyRestaurants({
    enabled: activeTab === 'auto' && Boolean(searchCenter) && !destinationSearch.mallIdentityLoading,
    location: searchCenter,
    mallPlaceId,
    mallIdentity,
    radiusKm: fetchRadiusKm,
    openNowOnly: destinationSearch.openNowOnly,
    selectedCategories,
  });

  const nearbyRestaurantsLoading = destinationSearch.mallIdentityLoading || nearbyRestaurantsFetching;
  const textSearch = useTextSearch({ location: destinationSearch.mallIdentityLoading ? null : searchCenter, mallPlaceId, mallIdentity, radiusKm: fetchRadiusKm, openNowOnly: destinationSearch.openNowOnly });

  const {
    authUid: groupAuthUid,
    isFirebaseConfigured,
    firebaseConfigError,
    authLoading: groupAuthLoading,
    authError: groupAuthError,
    displayName: groupDisplayName,
    resolvedDisplayName: groupResolvedDisplayName,
    setDisplayName: setGroupDisplayName,
    saveDisplayName: saveGroupDisplayName,
    roomId: groupRoomId,
    hostUid: groupHostUid,
    roomLink: groupRoomLink,
    isHost: isGroupHost,
    isCohost: isGroupCohost,
    canEditList: canEditGroupList,
    cohostUids: groupCohostUids,
    isBusy: groupRoomBusy,
    roomError: groupRoomError,
    clearRoomError: clearGroupRoomError,
    participants: groupParticipants,
    roomListNames: groupRoomListNames,
    roomPlaceIds: groupRoomPlaceIds,
    listLoaded: groupListLoaded,
    currentSpin: groupCurrentSpin,
    reactions: groupReactions,
    votes: groupVotes,
    createRoom: createGroupRoom,
    joinRoom: joinGroupRoom,
    leaveRoom: leaveGroupRoom,
    syncHostList,
    listSyncState: groupListSyncState,
    connected: groupConnected,
    retryRoomList, transferHost,
    preferences: groupPreferences,
    setPreference: setGroupPreference,
    restoreRoomPlaces,
    setParticipantCohost,
    requestHostSpin,
    sendReaction: sendGroupReaction,
    setGoingVote: setGroupGoingVote,
  } = useFirebaseGroupRoom();
  const {
    shouldShowBanner: showPwaInstallBanner,
    isPromptReady: isPwaPromptReady,
    dismissBanner: dismissPwaInstallBanner,
    promptInstall,
  } = usePwaInstallPrompt({
    spinCount: spins.length,
    showAfterSpins: 2,
  });
  const {
    challengeId,
    challengeLink,
    leaderboard: challengeLeaderboard,
    myParticipant: myChallengeParticipant,
    meta: challengeMeta,
    isBusy: challengeBusy,
    error: challengeError,
    createChallenge,
    joinChallenge,
    leaveChallenge,
    recordDailySpin,
  } = useSpinChallenge(groupAuthUid, groupResolvedDisplayName, {
    enabled: APP_FEATURES.spinChallenge,
  });
  const {
    events: discoverEvents,
    error: discoverFeedError,
    geoKey: discoverGeoKey,
    publishSpin: publishDiscoverSpin,
  } = useDiscoverFeed(location, groupAuthUid, {
    enabled: APP_FEATURES.discoverFeed,
  });

  const isGroupRoomActive = Boolean(groupRoomId);
  // Personal lists never change meaning while the user is in a shared room.
  const displayedManualRestaurants = useMemo(() => selectedManualList?.restaurants ?? [], [selectedManualList]);
  const roomManualRestaurantNames = useMemo(
    () => normalizeManualNames(roomManualRestaurants.map((restaurant) => restaurant.name)),
    [roomManualRestaurants],
  );
  const localFallbackAutoRestaurants = useMemo(
    () => localRestaurants.map((restaurant) => ({
      ...restaurant,
      source: 'local-fallback' as const,
      categoryConfidence: 'high' as const,
    })),
    []
  );
  const autoSourceRestaurants = useMemo(() => {
    if (!searchCenter) return [];
    if (nearbyRestaurants.length > 0) return filterMallRestaurants(nearbyRestaurants, mallPlaceId, mallIdentity);
    if (shouldUseLocalFallback && !mallPlaceId) return localFallbackAutoRestaurants;
    return [];
  }, [searchCenter, nearbyRestaurants, shouldUseLocalFallback, localFallbackAutoRestaurants, mallPlaceId, mallIdentity]);
  const autoDataSourceLabel = useMemo(() => {
    if (!searchCenter) return null;
    if (mallPlaceId) return nearbyRestaurantsLoading ? 'Checking restaurants inside this mall…' : 'Includes restaurants matched to this mall. Coverage may be incomplete.';
    if (nearbyRestaurantsLoading) return 'Loading nearby restaurants...';
    if (nearbyRestaurantsSource === 'google-cache') {
      if (!nearbyLastSyncedAt) return 'Using cached nearby results (refresh after moving >100m).';
      return `Using cached nearby results (refresh after moving >100m, last sync ${formatAbsoluteSyncTime(nearbyLastSyncedAt)}).`;
    }
    if (nearbyRestaurantsSource === 'google-live') {
      if (!nearbyLastSyncedAt) return 'Using live nearby results.';
      return `Using live nearby results (synced ${formatAbsoluteSyncTime(nearbyLastSyncedAt)}).`;
    }
    if (shouldUseLocalFallback) return 'Google unavailable. Using local fallback results.';
    return null;
  }, [
    searchCenter,
    mallPlaceId,
    nearbyLastSyncedAt,
    nearbyRestaurantsLoading,
    nearbyRestaurantsSource,
    shouldUseLocalFallback,
  ]);

  const togglePriceRange = (price: Restaurant['priceRange']) => {
    setSelectedPriceRanges((prev) =>
      prev.includes(price) ? prev.filter((p) => p !== price) : [...prev, price]
    );
    setShowAllRoundRestaurants(false);
  };

  const handleCategoryChange = useCallback((categories: FoodCategory[]) => {
    setSelectedCategories(categories);
    setShowAllRoundRestaurants(false);
  }, []);

  useEffect(() => {
    const intervalId = window.setInterval(() => {
      setUiNowMs(Date.now());
    }, 60_000);

    return () => {
      window.clearInterval(intervalId);
    };
  }, []);

  // Update current meal time
  useEffect(() => {
    const updateMealTime = () => {
      setCurrentMealTime(getCurrentMealTime());
    };

    updateMealTime();
    const interval = setInterval(updateMealTime, 60000); // Check every minute

    return () => clearInterval(interval);
  }, []);

  const avoidedRestaurantIds = useMemo(() => {
    const ids = new Set<string>();
    for (const fav of favourites) {
      if (fav.userRating === 'avoid') {
        ids.add(fav.id);
        if (fav.restaurant.googlePlaceId) ids.add(fav.restaurant.googlePlaceId);
      }
    }
    return ids;
  }, [favourites]);

  // Nearby favourites: favourites within ~1.5 km of the user's current location
  const nearbyFavourites = useMemo(() => {
    if (!location) return [];
    return findNearbyFavourites(favourites, location.lat, location.lng);
  }, [favourites, location]);

  // Favourite category visit counts — used to boost popular categories in selector
  const favouriteCategoryCounts = useMemo(() => {
    const counts: Partial<Record<FoodCategory, number>> = {};
    for (const fav of favourites) {
      if (fav.userRating === 'avoid') continue;
      for (const cat of fav.restaurant.category) {
        counts[cat] = (counts[cat] ?? 0) + fav.visitCount;
      }
    }
    return counts;
  }, [favourites]);

  const spinHistorySummary = useMemo(() => {
    const categoryCounter = new Map<string, number>();
    const restaurantIds = new Set<string>();

    for (const spin of spins) {
      const restaurant = spin.restaurant;
      const category = restaurant.category?.[0] ?? 'other';
      categoryCounter.set(category, (categoryCounter.get(category) ?? 0) + 1);
      restaurantIds.add(restaurant.googlePlaceId ?? restaurant.id);
    }

    const topCategory = [...categoryCounter.entries()]
      .sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;

    const monthKey = new Date().toLocaleString([], { month: 'short', year: 'numeric' });
    const spinsThisMonth = spins.filter((spin) => (
      new Date(spin.timestamp).toLocaleString([], { month: 'short', year: 'numeric' }) === monthKey
    )).length;

    const recentSpins = [...spins]
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
      .slice(0, SPIN_HISTORY_PREVIEW_COUNT);

    return {
      totalSpins: spins.length,
      uniqueRestaurants: restaurantIds.size,
      topCategory,
      currentStreak: calculateCurrentSpinStreak(spins.map((spin) => spin.timestamp)),
      spinsThisMonth,
      recentSpins,
    };
  }, [spins]);

  const filterResult = useMemo(() => (
    enhancedFilterRestaurants(
      autoSourceRestaurants,
      searchCenter,
      selectedCategories,
      mallPlaceId ? Infinity : destinationSearch.radiusKm,
      selectedPriceRanges,
      'all',
      mallPlaceId ? `${mallPlaceId}:${nearbyLastSyncedAt}:${autoSourceRestaurants.map((restaurant) => restaurant.id).sort().join(',')}` : undefined,
      avoidedRestaurantIds,
      destinationSearch.openNowOnly,
    )
  ), [autoSourceRestaurants, searchCenter, selectedCategories, selectedPriceRanges, avoidedRestaurantIds, destinationSearch.radiusKm, destinationSearch.openNowOnly, mallPlaceId, nearbyLastSyncedAt]);

  const filteredRestaurants = useMemo(
    () => applyServesFilters(filterResult.results, activeServesFilters),
    [filterResult.results, activeServesFilters],
  );
  const closingSoonExcludedCount = filterResult.closingSoonExcludedCount;
  const closedNowExcludedCount = filterResult.closedNowExcludedCount;

  const autoAvailabilityHelperText = useMemo(() => {
    const messages: string[] = [];

    if (closingSoonExcludedCount > 0) {
      messages.push(
        `${closingSoonExcludedCount} place${closingSoonExcludedCount === 1 ? '' : 's'} will close in under ${AUTO_SPIN_MINUTES_UNTIL_CLOSE_CUTOFF} min, so they were skipped.`
      );
    }

    if (closedNowExcludedCount > 0) {
      messages.push(
        `${closedNowExcludedCount} place${closedNowExcludedCount === 1 ? '' : 's'} are closed right now.`
      );
    }

    return messages.join(' ');
  }, [closedNowExcludedCount, closingSoonExcludedCount]);

  const autoEmptyStateSubtitle = useMemo(() => {
    // Check if serves-filters are the culprit
    if (activeServesFilters.length > 0 && filterResult.results.length > 0 && filteredRestaurants.length === 0) {
      const labels = activeServesFilters.map(
        (id) => SERVES_FILTERS.find((f) => f.id === id)?.label ?? id,
      );
      return `None of the nearby places match your ${labels.join(' + ')} filter${labels.length > 1 ? 's' : ''}. Try removing a filter pill.`;
    }

    if (closingSoonExcludedCount > 0 && filteredRestaurants.length === 0) {
      return `Everything nearby is closed or closing within ${AUTO_SPIN_MINUTES_UNTIL_CLOSE_CUTOFF} min.`;
    }

    if (closedNowExcludedCount > 0 && filteredRestaurants.length === 0) {
      return 'Everything matching your filters is closed right now.';
    }

    return 'Try selecting different categories or check back during meal hours';
  }, [closedNowExcludedCount, closingSoonExcludedCount, filteredRestaurants.length, activeServesFilters, filterResult.results.length]);

  const roundRestaurants = useMemo(() => (
    filteredRestaurants.filter((restaurant) => !roundRemovedRestaurantIds.includes(restaurant.id))
  ), [filteredRestaurants, roundRemovedRestaurantIds]);

  const displayedRoundRestaurants = useMemo(() => {
    if (!showAllRoundRestaurants) return wheelRestaurants;
    const visible = new Set(wheelRestaurants.map(place => place.id));
    return [...wheelRestaurants, ...roundRestaurants.filter(place => !visible.has(place.id))];
  }, [roundRestaurants, wheelRestaurants, showAllRoundRestaurants]);

  const removeRestaurantForRound = useCallback((
    restaurantId: string,
    options?: { bumpKey?: boolean },
  ) => {
    const { bumpKey = true } = options ?? {};
    setRoundRemovedRestaurantIds((prev) => (prev.includes(restaurantId) ? prev : [...prev, restaurantId]));
    setWheelRestaurants((prev) => prev.filter((restaurant) => restaurant.id !== restaurantId));
    if (bumpKey) {
      setAutoWheelKey((prev) => prev + 1);
    }
  }, []);

  const handleAutoSpinStart = useCallback(() => {
    if (!pendingAutoRemovalId) return null;

    setPendingAutoRemovalId(null);
    removeRestaurantForRound(pendingAutoRemovalId, { bumpKey: false });
    return wheelRestaurants.filter((restaurant) => restaurant.id !== pendingAutoRemovalId);
  }, [pendingAutoRemovalId, removeRestaurantForRound, wheelRestaurants]);

  // Report an event to the daily quest and celebrate if it completes the quest.
  const { recordQuestEvent } = game;
  const reportQuestEvent = useCallback((event: QuestEvent) => {
    const result = recordQuestEvent(event);
    if (!result.completed || !result.quest) return;
    toast.success(`Quest complete: ${result.quest.title}`, {
      description: result.leveledUp
        ? `+${result.xp} XP. Level up! You are now level ${result.level}.`
        : `+${result.xp} XP`,
    });
  }, [recordQuestEvent]);

  // Handle spin complete
  const handleSpinComplete = useCallback((restaurant: Restaurant) => {
    trackEvent('spin_complete', { mode: 'auto', restaurant_name: restaurant.name, category: restaurant.category?.[0] ?? '' });
    recordSpin(restaurant, currentMealTime);
    void recordDailySpin();
    void publishDiscoverSpin(restaurant.name, currentMealTime);
    setPendingAutoRemovalId(restaurant.id);
    reportQuestEvent({ type: 'spin' });
  }, [currentMealTime, publishDiscoverSpin, recordDailySpin, recordSpin, reportQuestEvent]);

  const handleManualSpinComplete = useCallback((restaurant: Restaurant) => {
    trackEvent('spin_complete', { mode: 'manual', restaurant_name: restaurant.name });
    setManualSpinResult(restaurant);
    recordSpin(restaurant, currentMealTime);
    void recordDailySpin();
    void publishDiscoverSpin(restaurant.name, currentMealTime);
    reportQuestEvent({ type: 'spin' });
  }, [currentMealTime, recordSpin, publishDiscoverSpin, recordDailySpin, reportQuestEvent]);

  const favouriteSavesInFlight = useRef(new Set<string>());
  const handleSaveFavourite = useCallback(async (restaurant: Restaurant, mode: 'auto' | 'manual') => {
    trackEvent('favourite_saved', { restaurant_name: restaurant.name, mode });
    const favouriteId = deriveFavouriteId(restaurant);
    if (favouriteSavesInFlight.current.has(favouriteId)) return;
    favouriteSavesInFlight.current.add(favouriteId);
    const isNewFavourite = !isFavouriteCheck(restaurant);
    try {
      await saveFavourite(restaurant, mode === 'auto' ? 'spin-auto' : 'spin-manual');
      toast.success(`${restaurant.name} saved to favourites!`, {
        description: 'Find it in My list → Favourites.',
      });
      if (isNewFavourite) reportQuestEvent({ type: 'favourite-saved' });
    } catch {
      toast.error('Could not save this place. Please try again.');
    } finally {
      favouriteSavesInFlight.current.delete(favouriteId);
    }
  }, [isFavouriteCheck, reportQuestEvent, saveFavourite]);

  const handleShareResult = useCallback(async (restaurant: Restaurant, cardElement: HTMLElement) => {
    trackEvent('share_result_open', { restaurant_name: restaurant.name, tab: activeTab });

    try {
      const shareMethod = await shareCard({
        element: cardElement,
        fileName: `eatspin-${restaurant.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') || 'result'}`,
        title: `EatSpin picked ${restaurant.name}`,
        text: `We spun ${restaurant.name} on EatSpin. Try your luck!`,
        url: typeof window !== 'undefined' ? window.location.origin : '',
      });

      trackEvent('share_result_success', {
        restaurant_name: restaurant.name,
        method: shareMethod,
        tab: activeTab,
      });

      toast.success('Share ready!', {
        description: shareMethod === 'download'
          ? 'Image downloaded. Share it in your group chat.'
          : 'Shared successfully.',
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown';
      trackEvent('share_result_failure', {
        restaurant_name: restaurant.name,
        tab: activeTab,
        error: message,
      });
      toast.error('Unable to share this result right now.');
    }
  }, [activeTab]);

  const handleAutoSpinAgain = useCallback((restaurant: Restaurant) => {
    respinCountRef.current += 1;
    trackEvent('spin_again_requested', {
      restaurant_name: restaurant.name,
      round_size: wheelRestaurants.length,
      respin_count: respinCountRef.current,
    });

    if (typeof window === 'undefined') return;

    try {
      const raw = window.localStorage.getItem(SPIN_REJECTION_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) as Record<string, number> : {};
      const key = restaurant.googlePlaceId ?? restaurant.id;
      parsed[key] = (parsed[key] ?? 0) + 1;
      window.localStorage.setItem(SPIN_REJECTION_STORAGE_KEY, JSON.stringify(parsed));
    } catch {
      // Best-effort local signal; analytics still tracks action.
    }
  }, [wheelRestaurants.length]);

  const handlePwaInstall = useCallback(async () => {
    trackEvent('pwa_install_prompt_open', { spin_count: spins.length });
    const outcome = await promptInstall();

    if (outcome === 'accepted') {
      trackEvent('pwa_install_accepted', { spin_count: spins.length });
      toast.success('App installation started.');
      return;
    }

    if (outcome === 'dismissed') {
      trackEvent('pwa_install_prompt_dismissed', { spin_count: spins.length });
      toast('Install prompt dismissed for now.');
      return;
    }

    toast('Install prompt is unavailable on this browser right now.');
  }, [promptInstall, spins.length]);

  const handleDismissPwaBanner = useCallback(() => {
    dismissPwaInstallBanner();
    trackEvent('pwa_install_banner_closed', { spin_count: spins.length });
  }, [dismissPwaInstallBanner, spins.length]);

  const handleShareSpinWrapped = useCallback(async () => {
    const topCategoryLabel = spinHistorySummary.topCategory ?? 'mixed cuisines';
    const summaryText = `I spun ${spinHistorySummary.totalSpins} times on EatSpin with a ${spinHistorySummary.currentStreak}-day streak. Top category: ${topCategoryLabel}.`;
    trackEvent('spin_wrapped_share_open', {
      total_spins: spinHistorySummary.totalSpins,
      current_streak: spinHistorySummary.currentStreak,
    });

    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'My EatSpin Wrapped',
          text: summaryText,
          url: window.location.origin,
        });
        trackEvent('spin_wrapped_share_success');
        return;
      } catch {
        trackEvent('spin_wrapped_share_cancelled');
        return;
      }
    }

    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(`${summaryText} ${window.location.origin}`);
      toast.success('Wrapped summary copied to clipboard.');
      trackEvent('spin_wrapped_share_copied');
    }
  }, [spinHistorySummary]);

  const dismissFirstRunOnboarding = useCallback(() => {
    setShowOnboarding(false);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(FIRST_RUN_ONBOARDING_SEEN_KEY, '1');
    }
    trackEvent('first_run_onboarding_dismissed');
  }, []);

  const handleOnboardingOpenAutoMode = useCallback(() => {
    setAppTab('spin');
    scrollPageToTop(false);
    trackEvent('first_run_onboarding_auto_mode_opened');
  }, []);

  const handleCreateChallenge = useCallback(() => {
    trackEvent('challenge_create_requested');
    void createChallenge();
  }, [createChallenge]);

  const handleJoinChallenge = useCallback(() => {
    if (!challengeJoinInput.trim()) return;
    trackEvent('challenge_join_requested');
    void joinChallenge(challengeJoinInput);
    setChallengeJoinInput('');
  }, [challengeJoinInput, joinChallenge]);

  const handleCopyChallengeLink = useCallback(async () => {
    if (!challengeLink || typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return;
    await navigator.clipboard.writeText(challengeLink);
    toast.success('Challenge link copied.');
    trackEvent('challenge_link_copied');
  }, [challengeLink]);

  const handleLeaveChallenge = useCallback(() => {
    trackEvent('challenge_left');
    void leaveChallenge();
  }, [leaveChallenge]);

  const handleLetsGo = useCallback((restaurant: Restaurant, shownRarity?: Rarity): LetsGoReward => {
    trackEvent('lets_go_tapped', { restaurant_name: restaurant.name });

    // Rarity must be read before the visit is recorded below, which resets it to common.
    // The result card passes the tier it showed; other entry points derive it from the favourite.
    const lastVisitedAt = getLastVisitedAt(restaurant);
    const rarity = shownRarity ?? getRarity(lastVisitedAt);
    void recordVisitAndSave(restaurant);

    const reward = game.awardForLetsGo(restaurant.id, getRarityMultiplier(rarity));
    // The result card shows reward tiles (and a level-up modal) itself, so only callers that
    // do not pass a tier, such as craving search, still get the XP toast.
    if (reward.awarded && shownRarity === undefined) {
      const xpText = reward.multiplier > 1
        ? `+${reward.xp} XP (${RARITY_LABEL[rarity]} ${reward.multiplier}x)`
        : `+${reward.xp} XP`;
      toast.success(`${xpText}, +${reward.coins} coins`, {
        description: reward.leveledUp ? `Level up! You are now level ${game.level + 1}.` : undefined,
      });
    }
    reportQuestEvent({ type: 'lets-go', rarity, neverVisited: lastVisitedAt === undefined });

    // Enqueue feedback for next app open
    const favId = deriveFavouriteId(restaurant);
    enqueueFeedback({ favouriteId: favId, restaurantName: restaurant.name });

    // Open Google Maps navigation — prefer the official URI from the API
    window.open(getMapsUrl(restaurant), '_blank', 'noopener,noreferrer');

    // The Result view shows this message itself, where a toast would sit on top of the reward tiles.
    if (shownRarity === undefined) {
      toast.success(`Navigating to ${restaurant.name}!`, {
        description: 'We\'ll ask how it was next time you open the app.',
      });
    }

    return buildLetsGoReward(reward, rarity, spinHistorySummary.currentStreak);
  }, [game, getLastVisitedAt, recordVisitAndSave, reportQuestEvent, spinHistorySummary.currentStreak]);

  const handleRemoveFavourite = useCallback((id: string, name: string) => {
    trackEvent('favourite_removed', { favourite_id: id });
    void removeFavouriteEntry(id).then((deleted) => {
      toast(`Removed ${name} from favourites`, {
        duration: 5000,
        action: deleted
          ? {
              label: 'Undo',
              onClick: () => {
                void restoreFavouriteEntry(deleted).then(() => {
                  toast.success(`${name} restored to favourites`);
                });
              },
            }
          : undefined,
      });
    });
  }, [removeFavouriteEntry, restoreFavouriteEntry]);

  const setDisplayedManualRestaurants = useCallback((restaurants: Restaurant[]) => (
    updateSelectedManualList({ restaurants })
  ), [updateSelectedManualList]);

  const addManualRestaurantByName = useCallback((restaurantName: string) => {
    const name = restaurantName.trim();
    if (!name) return;

    const exists = displayedManualRestaurants.some(
      (restaurant) => restaurant.name.toLowerCase() === name.toLowerCase()
    );

    if (exists) {
      setManualInput('');
      return;
    }

    const nextRestaurants = [...displayedManualRestaurants, createManualRestaurant(name)];
    if (!setDisplayedManualRestaurants(nextRestaurants)) return;
    trackEvent('manual_restaurant_added', { name });
    setManualInput('');
    setManualSpinResult(null);
    setManualWheelKey((prev) => prev + 1);
  }, [displayedManualRestaurants, setDisplayedManualRestaurants]);

  const handleAddFavouriteToManualList = useCallback((name: string) => {
    addManualRestaurantByName(name);
    toast.success(`${name} added to spin list!`);
  }, [addManualRestaurantByName]);

  const handleFeedbackRate = useCallback((rating: 'suggest' | 'neutral' | 'avoid') => {
    if (!feedbackPending) return;
    trackEvent('feedback_given', { rating, restaurant_name: feedbackPending.restaurantName });
    void updateFavouriteRating(feedbackPending.favouriteId, rating);
    dismissFeedback();
    if (rating === 'suggest') {
      toast.success(`Great! We'll suggest ${feedbackPending.restaurantName} when you're nearby.`);
    } else if (rating === 'avoid') {
      toast(`${feedbackPending.restaurantName} won't be suggested again.`);
    }
  }, [dismissFeedback, feedbackPending, updateFavouriteRating]);

  const handleFeedbackDidntGo = useCallback(() => {
    if (!feedbackPending) return;
    trackEvent('feedback_didnt_go', { restaurant_name: feedbackPending.restaurantName });
    dismissFeedback();
  }, [dismissFeedback, feedbackPending]);

  // Handle spin attempt
  const handleSpinAttempt = () => {
    if (activeTab === 'auto' && placesBudget.nearbyBlocked) {
      trackEvent('spin_blocked', { mode: 'budget' });
      toast.error('Nearby spins are paused: monthly search budget reached. Try My List, or come back next month.');
      return false;
    }
    if (!canSpin(currentMealTime)) {
      trackEvent('spin_blocked', { mode: activeTab });
      setShowSpinLimitWarning(true);
      return false;
    }
    trackEvent('spin_start', { mode: activeTab, restaurant_count: activeTab === 'auto' ? wheelRestaurants.length : displayedManualRestaurants.length });
    respinCountRef.current = 0;
    return true;
  };

  // Handle subscription
  const handleSubscribe = () => {
    setIsPremium(true);
    setShowSubscription(false);
    setShowSpinLimitWarning(false);
  };

  const resetAutoWheel = () => {
    setShowSpinLimitWarning(false);
    setShowAllRoundRestaurants(false);
    setRoundRemovedRestaurantIds([]);
    setPendingAutoRemovalId(null);
    setWheelRestaurants([]);
    setAutoWheelKey((prev) => prev + 1);
  };

  const handleRadiusChange = (nextRadius: SearchRadius) => {
    if (nextRadius === destinationSearch.radiusKm) return;
    trackEvent('range_mode_changed', { mode: `${nextRadius}km` });
    destinationSearch.setRadiusKm(nextRadius);
    setShowAllRoundRestaurants(false);
    resetAutoWheel();
  };

  const handleOpenNowChange = (value: boolean) => {
    trackEvent('open_now_toggled', { open_now_only: value });
    destinationSearch.setOpenNowOnly(value);
    resetAutoWheel();
  };

  // Filters sheet "Reset": no cuisine, price or serves filter, and the default range.
  const handleResetFilters = () => {
    setSelectedCategories([]);
    setSelectedPriceRanges([]);
    setActiveServesFilters([]);
    setShowAllRoundRestaurants(false);
    destinationSearch.resetRadius();
    resetAutoWheel();
  };

  // The pinned Spin button runs the wheel through here. The first spin of a round goes
  // through the budget guard; spinning again after a result does not, as it did before.
  const handleWheelSpinStart = () => {
    if (!pendingAutoRemovalId && !handleSpinAttempt()) return [];
    return handleAutoSpinStart();
  };

  const shuffleWheel = () => {
    trackEvent('shuffle_wheel', { restaurant_count: roundRestaurants.length });
    const next = drawWheel(roundRestaurants, wheelQueue.current, wheelRestaurants);
    wheelQueue.current = next.queue;
    setPendingAutoRemovalId(null);
    setShowAllRoundRestaurants(false);
    setWheelRestaurants(next.choices);
  };

  // The Spin screen always shows a wheel. Fill it as soon as there are places, and fill it
  // again when the range, filters or the nearby results change what can be on it. A winner
  // waiting to be dropped belongs to the old wheel, so a refill starts a fresh round.
  const wheelSeedKey = [
    searchIdentity,
    selectedCategories.join(','),
    selectedPriceRanges.join(','),
    activeServesFilters.join(','),
    autoSourceRestaurants.length,
  ].join('|');
  useEffect(() => {
    if (appTab !== 'spin' || !searchCenter || isSpinning || roundRestaurants.length === 0) return;
    const roundIds = new Set(roundRestaurants.map((restaurant) => restaurant.id));
    const isStale = wheelRestaurants.length < Math.min(2, roundRestaurants.length) || wheelRestaurants.some((restaurant) => !roundIds.has(restaurant.id));
    if (!isStale && seededWheelKeyRef.current === wheelSeedKey) return;
    // Removing one choice should leave the other slices alone while a spin is possible.
    const refill = seededWheelKeyRef.current === wheelSeedKey && wheelRestaurants.length > 0;
    seededWheelKeyRef.current = wheelSeedKey;
    setPendingAutoRemovalId(null);
    const next = refill
      ? drawWheel(roundRestaurants, wheelQueue.current, wheelRestaurants)
      : drawWheel(roundRestaurants);
    wheelQueue.current = next.queue;
    setWheelRestaurants(next.choices);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appTab, isSpinning, searchCenter, roundRestaurants, wheelRestaurants, wheelSeedKey]);

  const handleTabChange = (tab: AppTab) => {
    if (tab === appTab) {
      scrollPageToTop(true);
      return;
    }

    trackEvent('tab_switched', { tab: getTabAnalyticsName(tab) });
    setAppTab(tab);
    if (tab === 'spin') {
      setWheelRestaurants([]);
      setRoundRemovedRestaurantIds([]);
      setPendingAutoRemovalId(null);
      setAutoWheelKey((prev) => prev + 1);
    } else if (tab === 'list') {
      setManualSpinResult(null);
      setManualWheelKey((prev) => prev + 1);
    }
    scrollPageToTop(false);
  };

  const addManualRestaurant = () => {
    addManualRestaurantByName(manualInput);
  };

  const buildRestaurantsFromNames = useCallback((names: string[]) => {
    const uniqueNames = names
      .map((name) => name.trim())
      .filter(Boolean)
      .filter((name, index, arr) => arr.findIndex((item) => item.toLowerCase() === name.toLowerCase()) === index);

    return uniqueNames.map((name) => createManualRestaurant(name));
  }, []);

  const listNameSuggestion = useMemo(
    () => getSuggestedManualListName(listNameInput, listMealTimeInput),
    [listMealTimeInput, listNameInput],
  );

  const normalizeManualListName = useCallback((name: string) => name.trim().toLowerCase(), []);

  const duplicateManualListForSave = useMemo(() => {
    const nextName = listNameSuggestion.trim();
    if (!nextName || !selectedManualList) return null;

    return manualLists.find((list) => (
      list.id !== selectedManualList.id
      && normalizeManualListName(list.name) === normalizeManualListName(nextName)
    )) ?? null;
  }, [listNameSuggestion, manualLists, normalizeManualListName, selectedManualList]);

  const buildUniqueManualListName = useCallback((baseName: string) => {
    const trimmedBaseName = baseName.trim();
    if (!trimmedBaseName) return 'My list';

    let candidateName = trimmedBaseName;
    let duplicateIndex = 2;

    while (manualLists.some((list) => normalizeManualListName(list.name) === normalizeManualListName(candidateName))) {
      candidateName = `${trimmedBaseName} (${duplicateIndex})`;
      duplicateIndex += 1;
    }

    return candidateName;
  }, [manualLists, normalizeManualListName]);

  const handleSelectSavedManualList = useCallback((listId: string) => {
    const nextList = manualLists.find((list) => list.id === listId);
    if (!nextList) return;

    hasUserSelectedManualListRef.current = true;
    setIsEditingListDetails(false);
    setIsCreatingNewList(false);
    selectManualList(listId);
    setManualSpinResult(null);
    setManualWheelKey((prev) => prev + 1);

    trackEvent('manual_list_selected', {
      list_id: nextList.id,
      list_name: nextList.name,
      count: nextList.restaurants.length,
    });
  }, [manualLists, selectManualList]);

  const handleCreateManualList = useCallback(() => {
    const baseName = getSuggestedManualListName('', listMealTimeInput);
    const suggestedName = buildUniqueManualListName(baseName);
    setListNameInput(suggestedName);
    setIsEditingListDetails(true);
    setIsCreatingNewList(true);
  }, [buildUniqueManualListName, listMealTimeInput]);

  const handleSaveManualListDetails = useCallback(() => {
    const nextName = listNameSuggestion.trim();
    if (duplicateManualListForSave) {
      toast.error(`A saved list named "${duplicateManualListForSave.name}" already exists.`);
      return;
    }

    if (isCreatingNewList) {
      const newList = createNewManualList({ name: nextName, mealTime: listMealTimeInput });
      hasUserSelectedManualListRef.current = true;
      setIsEditingListDetails(false);
      setIsCreatingNewList(false);
      setManualSpinResult(null);
      setManualWheelKey((prev) => prev + 1);
      trackEvent('manual_list_created', {
        list_id: newList.id,
        list_name: newList.name,
        meal_time: newList.mealTime ?? 'none',
      });
      toast.success(`Created "${newList.name}".`);
      return;
    }

    if (!selectedManualList) return;

    if (!updateSelectedManualList({
      name: nextName,
      mealTime: listMealTimeInput,
    })) return;
    trackEvent('manual_list_updated', {
      list_id: selectedManualList.id,
      list_name: nextName,
      meal_time: listMealTimeInput ?? 'none',
      count: selectedManualList.restaurants.length,
    });
    setIsEditingListDetails(false);
    toast.success(`Saved details for "${nextName}".`);
  }, [createNewManualList, duplicateManualListForSave, isCreatingNewList, listMealTimeInput, listNameSuggestion, selectedManualList, updateSelectedManualList]);

  const handleCancelEditListDetails = useCallback(() => {
    if (isCreatingNewList) {
      setIsEditingListDetails(false);
      setIsCreatingNewList(false);
      if (selectedManualList) {
        setListNameInput(selectedManualList.name);
        setListMealTimeInput(selectedManualList.mealTime);
      }
      return;
    }
    if (!selectedManualList) return;
    setListNameInput(selectedManualList.name);
    setListMealTimeInput(selectedManualList.mealTime);
    setIsEditingListDetails(false);
  }, [isCreatingNewList, selectedManualList]);

  const handleSaveRoomListToManualLists = useCallback(() => {
    if (!isGroupRoomActive || roomManualRestaurantNames.length === 0) return;

    const roomMealTime = getPreferredManualMealTime();
    const roomListBaseName = getSuggestedManualListName(groupRoomId ? `Room ${groupRoomId}` : 'Saved room', roomMealTime);
    const nextName = buildUniqueManualListName(roomListBaseName);
    const newList = createNewManualList({
      name: nextName,
      mealTime: roomMealTime,
      restaurants: buildRestaurantsFromNames(roomManualRestaurantNames),
    });

    if (!newList) return;
    trackEvent('manual_list_saved_from_room', {
      room_id: groupRoomId,
      list_id: newList.id,
      list_name: newList.name,
      count: roomManualRestaurantNames.length,
    });
    toast.success(`Saved this room list as "${newList.name}".`, {
      description: 'Find it in My list anytime. Your room stays open.',
    });
  }, [
    buildRestaurantsFromNames,
    buildUniqueManualListName,
    createNewManualList,
    roomManualRestaurantNames,
    groupRoomId,
    isGroupRoomActive,
  ]);

  const handleDeleteManualList = useCallback(async () => {
    if (!selectedManualList) return;

    if (!await confirm({ title: 'Delete this list?', description: `${selectedManualList.name} and its ${selectedManualList.restaurants.length} ${selectedManualList.restaurants.length === 1 ? 'place' : 'places'} will be removed from this device.`, accept: 'Delete list', cancel: 'Keep list' })) return;

    if (!deleteManualList(selectedManualList.id)) return;
    hasUserSelectedManualListRef.current = true;
    setManualSpinResult(null);
    setManualWheelKey((prev) => prev + 1);
    trackEvent('manual_list_deleted', {
      list_id: selectedManualList.id,
      list_name: selectedManualList.name,
    });

    const deleted = structuredClone(selectedManualList);
    toast.success(`Deleted "${selectedManualList.name}".`, { duration: 8000,
      action: { label: 'Undo', onClick: () => { try { restoreDeletedList(deleted); } catch (error) { toast.error(String(error)); } } } });
  }, [confirm, deleteManualList, selectedManualList, restoreDeletedList]);
  const removeManualRestaurant = (id: string) => {
    const nextRestaurants = displayedManualRestaurants.filter((restaurant) => restaurant.id !== id);
    const removed = displayedManualRestaurants.find((r) => r.id === id);
    if (removed) trackEvent('manual_restaurant_removed', { name: removed.name });
    if (!setDisplayedManualRestaurants(nextRestaurants)) return;
    const removedListId = selectedManualListId;
    if (removed) toast.success(`Removed ${removed.name}.`, { duration: 8000, action: {
      label: 'Undo', onClick: () => {
        restorePlaces(removedListId, [removed]);
      },
    } });
    setManualSpinResult(null);
    setManualWheelKey((prev) => prev + 1);
  };

  const clearManualRestaurants = async () => {
    if (!await confirm({ title: 'Clear all places?', description: `Remove the ${displayedManualRestaurants.length} places from this list? You can undo this for a short time.`, accept: 'Clear places', cancel: 'Keep places' })) return;
    const removed = structuredClone(displayedManualRestaurants);
    const removedListId = selectedManualListId;
    if (!setDisplayedManualRestaurants([])) return;
    toast.success('List cleared.', { duration: 8000, action: { label: 'Undo', onClick: () => {
      restorePlaces(removedListId, removed);
    } } });
    setManualSpinResult(null);
    setManualWheelKey((prev) => prev + 1);
  };

  const manualHelperText = useMemo(() => {
    if (displayedManualRestaurants.length === 0) return 'Add restaurants to start';
    if (displayedManualRestaurants.length === 1) return 'Add at least 2 restaurants to spin';
    return undefined;
  }, [displayedManualRestaurants.length]);

  useEffect(() => {
    if (!selectedManualList) return;
    setListNameInput(selectedManualList.name);
    setListMealTimeInput(selectedManualList.mealTime);
  }, [selectedManualList]);

  const hasManualListDetailsChanged = useMemo(() => {
    if (!selectedManualList) return false;
    return selectedManualList.name !== listNameSuggestion.trim() || selectedManualList.mealTime !== listMealTimeInput;
  }, [listMealTimeInput, listNameSuggestion, selectedManualList]);

  const manualListNameHelperText = duplicateManualListForSave
    ? `List name already used by ${duplicateManualListForSave.name}.`
    : listNameSuggestion.trim() !== listNameInput.trim()
      ? `Use suggestion: ${listNameSuggestion}`
      : '';

  // selectedManualListLabel removed — chip bar shows names inline

  const groupSpinDisplay = useMemo(() => {
    if (!isGroupRoomActive || !groupCurrentSpin) return null;

    const ageMs = Math.max(0, Math.max(groupSpinNow, Date.now()) - groupCurrentSpin.startedAt);
    return {
      winnerName: groupCurrentSpin.winnerName,
      startedAt: groupCurrentSpin.startedAt,
      ageMs,
      shouldReplay: ageMs <= GROUP_SPIN_REPLAY_WINDOW_MS,
      relativeText: formatRelativeSpinTime(ageMs),
      absoluteText: formatAbsoluteSpinTime(groupCurrentSpin.startedAt),
    };
  }, [groupCurrentSpin, groupSpinNow, isGroupRoomActive]);

  const shuffleManualRestaurants = useCallback(() => {
    const shuffledRestaurants = shuffleOrder(displayedManualRestaurants);
    if (!setDisplayedManualRestaurants(shuffledRestaurants)) return;
    setManualSpinResult(null);
    setManualWheelKey((prev) => prev + 1);
  }, [displayedManualRestaurants, setDisplayedManualRestaurants]);

  // Use the acknowledged snapshot while the editor's optimistic mirror hydrates.
  // Stable room/name IDs keep result actions consistent across replay and reload.
  const groupWheelRestaurants = useMemo(() => {
    const names = groupListSyncState === 'saved' ? groupRoomListNames : roomManualRestaurantNames;
    return normalizeManualNames(names).map(name => {
      const googlePlaceId = groupRoomPlaceIds[name.toLowerCase()];
      return {
        ...createManualRestaurant(name), id: `manual-room-${groupRoomId}-${encodeURIComponent(name.toLowerCase())}`,
        ...(googlePlaceId ? { googlePlaceId } : {}),
      };
    });
  }, [groupListSyncState, groupRoomId, groupRoomListNames, groupRoomPlaceIds, roomManualRestaurantNames]);

  const groupExternalSpin = useMemo(() => {
    if (!isGroupRoomActive || !groupCurrentSpin) return null;

    const normalizedWinner = groupCurrentSpin.winnerName.trim().toLowerCase();
    const winnerIndexFromName = groupWheelRestaurants.findIndex(
      (restaurant) => restaurant.name.trim().toLowerCase() === normalizedWinner,
    );

    return {
      spinId: groupCurrentSpin.spinId,
      winnerIndex: winnerIndexFromName >= 0 ? winnerIndexFromName : groupWheelRestaurants.length,
      restaurant: winnerIndexFromName >= 0 ? groupWheelRestaurants[winnerIndexFromName] : {
        ...createManualRestaurant(groupCurrentSpin.winnerName),
        id: `manual-room-${groupRoomId}-${encodeURIComponent(groupCurrentSpin.winnerName.toLowerCase())}`,
      },
      animate: Boolean(groupSpinDisplay?.shouldReplay && revealedGroupEvent !== `${groupRoomId}:${groupCurrentSpin.spinId}`),
    };
  }, [groupWheelRestaurants, groupCurrentSpin, groupRoomId, groupSpinDisplay?.shouldReplay, isGroupRoomActive, revealedGroupEvent]);

  const groupEventKey = groupCurrentSpin ? `${groupRoomId}:${groupCurrentSpin.spinId}` : null;
  const groupStage = groupEventKey
    ? revealedGroupEvent === groupEventKey ? 'finished' : 'spinning'
    : 'preparing';
  const handleGroupResultRevealed = useCallback((_restaurant: Restaurant, spinId?: string) => {
    if (spinId) setRevealedGroupEvent(`${groupRoomId}:${spinId}`);
  }, [groupRoomId]);
  const handleGroupWheelComplete = useCallback((restaurant: Restaurant) => {
    if (!groupEventKey || completedGroupEventsRef.current.has(groupEventKey)) return;
    completedGroupEventsRef.current.add(groupEventKey);
    trackEvent('spin_complete', { mode: 'group', restaurant_name: restaurant.name });
    void recordDailySpin();
    void publishDiscoverSpin(restaurant.name, currentMealTime);
    reportQuestEvent({ type: 'spin' });
  }, [currentMealTime, groupEventKey, publishDiscoverSpin, recordDailySpin, reportQuestEvent]);

  const changeRoomPlaces = useCallback((restaurants: Restaurant[], placeIds?: Record<string, string>) => {
    if (!isGroupRoomActive || !canEditGroupList || groupStage === 'spinning') return false;
    const before = roomManualRestaurantNames;
    setRoomManualRestaurants(restaurants);
    void syncHostList(normalizeManualNames(restaurants.map(restaurant => restaurant.name)), before, placeIds);
    return true;
  }, [canEditGroupList, groupStage, isGroupRoomActive, roomManualRestaurantNames, syncHostList]);

  const addRoomPlace = useCallback((input: string) => {
    const name = input.trim().replace(/\s+/g, ' ');
    if (!name) return false;
    if (name.length > GROUP_ROOM_NAME_MAX_LENGTH) {
      toast.error(`Room place names can have up to ${GROUP_ROOM_NAME_MAX_LENGTH} characters.`);
      return false;
    }
    if (roomManualRestaurantNames.some(existing => existing.toLowerCase() === name.toLowerCase())) {
      toast.info('That place is already in this room.');
      return false;
    }
    if (roomManualRestaurants.length >= 60) {
      toast.error('A room can contain up to 60 places.');
      return false;
    }
    return changeRoomPlaces([...roomManualRestaurants, createManualRestaurant(name)]);
  }, [changeRoomPlaces, roomManualRestaurantNames, roomManualRestaurants]);

  const removeRoomPlace = useCallback((id: string) => {
    const removed = roomManualRestaurants.find(place => place.id === id);
    if (!removed || !changeRoomPlaces(roomManualRestaurants.filter(place => place.id !== id))) return;
    const targetRoom = groupRoomId;
    toast('Place removed from room.', { duration: 8000, action: {
      label: 'Undo', onClick: () => restoreRoomPlaces(targetRoom, [removed.name]),
    } });
  }, [changeRoomPlaces, groupRoomId, restoreRoomPlaces, roomManualRestaurants]);

  const clearRoomPlaces = useCallback(async () => {
    if (!canEditGroupList || groupStage === 'spinning') return;
    if (!await confirm({ title: 'Clear room places?', description: `Remove the ${roomManualRestaurants.length} shared places? Personal lists stay unchanged.`, accept: 'Clear room places', cancel: 'Keep places' })) return;
    const removed = [...roomManualRestaurantNames];
    const targetRoom = groupRoomId;
    if (!changeRoomPlaces([])) return;
    toast('Room places cleared.', { duration: 8000, action: {
      label: 'Undo', onClick: () => restoreRoomPlaces(targetRoom, removed),
    } });
  }, [canEditGroupList, changeRoomPlaces, confirm, groupRoomId, groupStage, restoreRoomPlaces, roomManualRestaurantNames, roomManualRestaurants.length]);

  const useSavedListInRoom = useCallback(async (id: string) => {
    const list = manualLists.find(item => item.id === id);
    if (!list || !canEditGroupList || !groupConnected || groupStage === 'spinning') return false;
    const names = normalizeManualNames(list.restaurants.map(place => place.name.replace(/\s+/g, ' ')));
    if (!names.length || names.length > 60 || names.some(name => name.length > GROUP_ROOM_NAME_MAX_LENGTH)) {
      toast.error(`Use 1–60 places, with names up to ${GROUP_ROOM_NAME_MAX_LENGTH} characters. Edit your personal list before loading it.`);
      return false;
    }
    if (roomManualRestaurants.length && !await confirm({ title: 'Replace room places?', description: `Share the ${names.length} places from “${list.name}” with this room? This replaces the room places. Your personal copy stays unchanged.`, accept: 'Use this list in room', cancel: 'Keep room places' })) return false;
    return changeRoomPlaces(buildRestaurantsFromNames(names));
  }, [buildRestaurantsFromNames, canEditGroupList, changeRoomPlaces, confirm, groupConnected, groupStage, manualLists, roomManualRestaurants.length]);

  const useNearbyInRoom = useCallback(async (places: RoomNearbyPlace[]) => {
    if (!canEditGroupList || !groupConnected || groupStage === 'spinning' || !places.length) return false;
    const names = normalizeManualNames(places.map(place => place.name));
    if (roomManualRestaurants.length && !await confirm({ title: 'Replace room places?', description: `Share these ${names.length} nearby places with this room? This replaces the room places.`, accept: 'Share nearby places', cancel: 'Keep room places' })) return false;
    return changeRoomPlaces(buildRestaurantsFromNames(names), roomPlaceIdMap(places));
  }, [buildRestaurantsFromNames, canEditGroupList, changeRoomPlaces, confirm, groupConnected, groupStage, roomManualRestaurants.length]);

  useEffect(() => {
    if (!isGroupRoomActive || !groupCurrentSpin) return;

    const intervalId = window.setInterval(() => {
      setGroupSpinNow(Date.now());
    }, 30_000);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [groupCurrentSpin, isGroupRoomActive]);

  // Record the committed room event even when its wheel is not mounted.
  useEffect(() => {
    if (!isGroupRoomActive || !groupCurrentSpin || !groupRoomId) return;
    const restaurant = createManualRestaurant(groupCurrentSpin.winnerName);
    recordSpin(restaurant, currentMealTime, `group:${groupRoomId}:${groupCurrentSpin.spinId}`, groupCurrentSpin.startedAt);
  }, [currentMealTime, groupCurrentSpin, groupRoomId, isGroupRoomActive, recordSpin]);

  const handleRequestGroupSpin = useCallback(async (shortlist?: string[]) => {
    if (!isGroupRoomActive) return;
    if (!isGroupHost && !isGroupCohost) {
      toast.info('Only the room host or a co-host can start the spin.');
      return;
    }

    if (!groupConnected || groupListSyncState !== 'saved' || groupStage === 'spinning') {
      toast.info('Wait for the room to reconnect and finish saving before spinning.');
      return;
    }

    if (roomManualRestaurantNames.length < 2) {
      toast.info('Add at least 2 restaurants before spinning.');
      return;
    }

    const spinResult = await requestHostSpin(shortlist ?? roomManualRestaurantNames);
    if (!spinResult) return;
    trackEvent('group_spin_requested', { room_id: groupRoomId, restaurant_count: roomManualRestaurantNames.length });
    toast.success('Room spin started.');
  }, [roomManualRestaurantNames, groupRoomId, isGroupCohost, isGroupRoomActive, isGroupHost, requestHostSpin, groupConnected, groupListSyncState, groupStage]);

  const handleCreateGroupRoom = useCallback(async () => {
    trackEvent('group_room_created');
    setRoomManualRestaurants([]);
    setIsGroupSpinning(false);
    setRevealedGroupEvent(null);
    await createGroupRoom();
  }, [createGroupRoom]);

  const handleJoinGroupRoom = useCallback(async (value: string) => {
    trackEvent('group_room_joined', { room_id: value });
    setRoomManualRestaurants([]);
    setIsGroupSpinning(false);
    setRevealedGroupEvent(null);
    await joinGroupRoom(value);
  }, [joinGroupRoom]);

  const handleLeaveGroupRoom = useCallback(async () => {
    trackEvent('group_room_left', { room_id: groupRoomId });
    setRoomManualRestaurants([]);
    setIsGroupSpinning(false);
    setRevealedGroupEvent(null);
    await leaveGroupRoom();
  }, [groupRoomId, leaveGroupRoom]);

  useEffect(() => {
    if (!isGroupRoomActive || groupListSyncState === 'saving' || groupListSyncState === 'error') return;
    const normalizedRemoteNames = normalizeManualNames(groupRoomListNames);
    if (JSON.stringify(normalizedRemoteNames) === JSON.stringify(roomManualRestaurantNames)) return;
    const timeoutId = window.setTimeout(() => {
      setRoomManualRestaurants(buildRestaurantsFromNames(normalizedRemoteNames));
    }, 0);
    return () => window.clearTimeout(timeoutId);
  }, [buildRestaurantsFromNames, groupRoomListNames, groupListSyncState, isGroupRoomActive, roomManualRestaurantNames]);


  useEffect(() => {
    if (isGroupRoomActive || hasUserSelectedManualListRef.current) return;

    const preferredMealTime = getPreferredManualMealTime();

    if (autoLoadedMealTimeRef.current === preferredMealTime) return;

    autoLoadedMealTimeRef.current = preferredMealTime;

    const matchedList = selectDeterministicManualList(preferredMealTime);
    if (!matchedList) return;

    const timeoutId = window.setTimeout(() => {
      setManualSpinResult(null);
      setManualWheelKey((prev) => prev + 1);
    }, 0);

    return () => {
      window.clearTimeout(timeoutId);
    };
  }, [currentMealTime, isGroupRoomActive, selectDeterministicManualList]);

  // The one step most likely to put places back on the wheel; the pinned button runs it.
  const widerRadius = mallPlaceId ? null : nextWiderRadius(destinationSearch.radiusKm);
  const servesFiltersHideAll = activeServesFilters.length > 0 && filterResult.results.length > 0;
  const closuresHideAll = destinationSearch.openNowOnly && (closingSoonExcludedCount > 0 || closedNowExcludedCount > 0);
  const widenAction = widerRadius
    ? { label: `Widen to ${widerRadius} km`, onClick: () => handleRadiusChange(widerRadius) }
    : undefined;
  const emptyFixAction = servesFiltersHideAll
    ? undefined // The pinned button falls back to "Open filters", where the serves pills are.
    : closuresHideAll
      ? { label: 'Show closed places too', onClick: () => handleOpenNowChange(false) }
      : widenAction;

  // Why the Spin screen has nothing to spin.
  const autoEmptyState = mallPlaceId && autoSourceRestaurants.length === 0 && !nearbyRestaurantsLoading
    ? {
        title: nearbyRestaurantsError ? 'Unable to verify mall restaurants.' : 'No confirmed restaurants inside this mall yet.',
        subtitle: 'Your search is still inside-only. Choose nearby search to include places outside the mall.',
        action: { label: 'Search around this mall', onClick: () => { resetAutoWheel(); destinationSearch.setScope('around'); } },
      }
    : autoSourceRestaurants.length === 0
    ? (nearbyRestaurantsLoading ? null : {
        title: 'No restaurants found here yet.',
        subtitle: widerRadius
          ? `Nothing within ${destinationSearch.radiusKm} km. Try a wider radius.`
          : 'Try another area, or check back during meal hours.',
        action: widenAction,
      })
    : filteredRestaurants.length > 0
      ? {
          title: 'Every place was removed from this round.',
          subtitle: 'Reset the round to bring them back.',
          action: { label: 'Reset round', onClick: resetAutoWheel },
        }
      : {
          title: closingSoonExcludedCount > 0 || closedNowExcludedCount > 0
            ? 'No open spots left for the wheel right now.'
            : 'No matches — try clearing a filter.',
          subtitle: autoEmptyStateSubtitle,
          action: emptyFixAction,
        };

  return (
    <div
      className="mx-auto min-h-dvh w-full max-w-[480px] overflow-x-clip bg-arcade-yellow"
      style={{ paddingBottom: 'var(--bottom-nav-height)' }}
    >
      <main>
        {/* Spin screen */}
        {appTab === 'spin' && (
          <SpinScreen
            hud={{
              level: game.level,
              xpIntoLevel: game.xpIntoLevel,
              xpPerLevel: game.xpPerLevel,
              coins: game.coins,
              streak: spinHistorySummary.currentStreak,
            }}
            quest={{
              title: game.quest.quest.title,
              rewardXp: game.quest.quest.rewardXp,
              progress: game.quest.progress,
              target: game.quest.quest.target,
              completed: game.quest.completed,
            }}
            mealTime={currentMealTime}
            onMoodSelect={handleMoodSelect}
            hasLocation={Boolean(searchCenter)}
            destinationSearch={{
              destination: destinationSearch.destination,
              scope: destinationSearch.scope,
              onScopeChange: (scope) => { resetAutoWheel(); destinationSearch.setScope(scope); },
              hasDeviceLocation: Boolean(location) && !destinationSearch.needsMallSelection,
              disabled: isSpinning,
              onSelect: (destination) => { resetAutoWheel(); destinationSearch.selectDestination(destination); },
              onCurrentLocation: () => { resetAutoWheel(); destinationSearch.useCurrentLocation(); requestLocation(); },
            }}
            isLocationLoading={locationLoading}
            locationError={destinationSearch.needsMallSelection ? 'Your saved mall location expired. Choose the mall again, or explicitly use your current location.' : locationError}
            onRequestLocation={() => { destinationSearch.useCurrentLocation(); requestLocation(); }}
            filters={{
              radiusKm: destinationSearch.radiusKm,
              onRadiusChange: handleRadiusChange,
              openNowOnly: destinationSearch.openNowOnly,
              onOpenNowChange: handleOpenNowChange,
              selectedPriceRanges,
              onTogglePriceRange: togglePriceRange,
              selectedCategories,
              onCategoryChange: handleCategoryChange,
              activeServesFilters,
              onToggleServesFilter: handleToggleServesFilter,
              onReset: handleResetFilters,
              favouriteCategoryCounts,
              dataSourceLabel: autoDataSourceLabel,
              nearbyError: nearbyRestaurantsError,
              closingSoonCount: closingSoonExcludedCount,
              closedNowCount: closedNowExcludedCount,
            }}
            placeCount={roundRestaurants.length}
            isLoadingPlaces={nearbyRestaurantsLoading}
            emptyState={autoEmptyState}
            budgetBlocked={placesBudget.nearbyBlocked ? { used: placesBudget.nearbyUsed, cap: placesBudget.cap } : null}
            canSpin={!nearbyRestaurantsLoading && wheelRestaurants.length >= 2}
            isSpinning={isSpinning}
            onSpin={() => wheelRef.current?.spin()}
            wheel={(
              <RouletteWheel
                ref={wheelRef}
                key={`auto-${autoWheelKey}-${searchIdentity}`}
                hideSpinButton
                mallLabel={mallPlaceId ? destinationSearch.destination?.label : undefined}
                distanceOrigin={destinationSearch.destination?.label}
                scrollOnSpin={false}
                wheelMaxSize={SPIN_SCREEN_WHEEL_SIZE}
                restaurants={nearbyRestaurantsLoading ? [] : wheelRestaurants}
                totalCount={roundRestaurants.length}
                onSpinComplete={handleSpinComplete}
                isSpinning={isSpinning}
                setIsSpinning={setIsSpinning}
                onShuffle={shuffleWheel}
                onSpinStart={handleWheelSpinStart}
                onSaveFavourite={(r) => handleSaveFavourite(r, 'auto')}
                onLetsGo={handleLetsGo}
                onShareResult={handleShareResult}
                onSpinAgain={handleAutoSpinAgain}
                canSpinAgain={wheelRestaurants.length >= 2}
                isFavourite={isFavouriteCheck}
                getLastVisitedAt={getLastVisitedAt}
                getVisitCount={getVisitCount}
                helperText={autoAvailabilityHelperText || undefined}
                emptyStateTitle="No open restaurants ready to spin"
                emptyStateSubtitle={autoEmptyStateSubtitle}
              />
            )}
            limitWarning={showSpinLimitWarning && currentMealTime !== 'none' ? (
              <SpinLimitWarning
                mealTime={currentMealTime}
                onUpgrade={() => setShowSubscription(true)}
                onClose={() => setShowSpinLimitWarning(false)}
              />
            ) : null}
            isPremium={isPremium}
            roundReview={(
              <RoundReview
                remainingCount={roundRestaurants.length}
                restaurants={displayedRoundRestaurants}
                previewCount={wheelRestaurants.length}
                showAll={showAllRoundRestaurants}
                onToggleShowAll={() => setShowAllRoundRestaurants((prev) => !prev)}
                isFavourite={isFavouriteCheck}
                onSave={(restaurant) => handleSaveFavourite(restaurant, 'auto')}
                onRemove={removeRestaurantForRound}
                onResetRound={resetAutoWheel}
                formatTravel={mallPlaceId ? () => `Inside ${destinationSearch.destination!.label}` : destinationSearch.destination ? (km) => `${km.toFixed(1)} km from ${destinationSearch.destination!.label}` : estimateTravelTime}
              />
            )}
            pwaBanner={showPwaInstallBanner && isPwaPromptReady ? (
              <PwaInstallBanner
                spinCount={spins.length}
                onInstall={() => { void handlePwaInstall(); }}
                onDismiss={handleDismissPwaBanner}
              />
            ) : null}
            search={{
              query: textSearch.query,
              onSearch: textSearch.search,
              results: textSearch.results,
              isLoading: textSearch.isLoading,
              error: textSearch.error,
              matchLabel: textSearch.intent?.label,
              broadened: textSearch.broadened,
              recentSearches: textSearch.recentSearches,
              onLetsGo: handleLetsGo,
              onClear: textSearch.clearResults,
            }}
          />
        )}

        {/* My list screen */}
        {appTab === 'list' && (
          <ListScreen
            onShufflePlaces={shuffleManualRestaurants}
            tools={<ListTools inRoom={false}
              status={manualSaveError ? 'Save failed' : 'Saved on this device'}
              error={manualSaveError}
              onRetry={retryManualSave}
              lists={manualLists} selectedListId={selectedManualListId} onDuplicate={duplicateSelectedList} onExport={exportBackup} onPreview={previewBackup} onImport={importBackup} canDuplicate={Boolean(selectedManualList)} />}
            lists={manualLists}
            selectedListId={selectedManualListId}
            isReadOnly={false}
            onSelectList={handleSelectSavedManualList}
            onCreateList={handleCreateManualList}
            onShareList={() => setShareListOpen(true)}
            openWheelRequested={importedListToSpin === selectedManualListId}
            onStartEditing={() => setIsEditingListDetails(true)}
            onDeleteSelectedList={handleDeleteManualList}
            canDeleteList={manualLists.length > 1}
            details={isEditingListDetails ? {
              isCreating: isCreatingNewList,
              name: listNameInput,
              mealTime: listMealTimeInput,
              helperText: manualListNameHelperText,
              hasDuplicate: Boolean(duplicateManualListForSave),
              showSuggestion: !duplicateManualListForSave && listNameSuggestion.trim() !== listNameInput.trim(),
              canSave: !(
                (!isCreatingNewList && (!selectedManualList || !hasManualListDetailsChanged))
                || Boolean(duplicateManualListForSave)
              ),
              canDelete: Boolean(selectedManualList),
              onNameChange: setListNameInput,
              onMealTimeChange: setListMealTimeInput,
              onUseSuggestion: () => setListNameInput(listNameSuggestion),
              onSave: () => { try { handleSaveManualListDetails(); } catch (error) { toast.error(String(error)); } },
              onCancel: handleCancelEditListDetails,
              onDelete: handleDeleteManualList,
            } : null}
            places={displayedManualRestaurants}
            addValue={manualInput}
            onAddValueChange={setManualInput}
            onAddPlace={addManualRestaurant}
            onAddSuggestedPlace={addManualRestaurantByName}
            onRemovePlace={removeManualRestaurant}
            onClearPlaces={clearManualRestaurants}
            favourites={favourites}
            nearbyFavourites={nearbyFavourites.map((nearby) => ({
              favouriteId: nearby.favouriteId,
              name: nearby.restaurantName,
              travelText: estimateTravelTime(nearby.distanceKm),
              rarity: getRarity(favourites.find((favourite) => favourite.id === nearby.favouriteId)?.lastVisitedAt),
            }))}
            onAddFavouriteToList={handleAddFavouriteToManualList}
            onRemoveFavourite={handleRemoveFavourite}
            room={null}
            externalSpinId={null}
            wheel={(
              <RouletteWheel
                key={`manual-${manualWheelKey}-${displayedManualRestaurants.length}`}
                restaurants={displayedManualRestaurants}
                totalCount={displayedManualRestaurants.length}
                onSpinComplete={handleManualSpinComplete}
                isSpinning={isSpinning}
                setIsSpinning={setIsSpinning}
                onShuffle={shuffleManualRestaurants}
                canSpin={displayedManualRestaurants.length >= 2}
                helperText={manualHelperText}
                spinButtonLabel="Spin the Wheel!"
                emptyStateTitle="Add restaurants to start"
                emptyStateSubtitle="Type any restaurant you like…"
                onSaveFavourite={(r) => handleSaveFavourite(r, 'manual')}
                onLetsGo={handleLetsGo}
                onShareResult={handleShareResult}
                isFavourite={isFavouriteCheck}
                getLastVisitedAt={getLastVisitedAt}
              />
            )}
          />
        )}

        {/* Group screen */}
        {appTab === 'group' && (
          <GroupScreen
            isFirebaseConfigured={isFirebaseConfigured}
            firebaseConfigError={firebaseConfigError}
            authLoading={groupAuthLoading}
            authError={groupAuthError}
            authUid={groupAuthUid}
            displayName={groupDisplayName}
            resolvedDisplayName={groupResolvedDisplayName}
            setDisplayName={setGroupDisplayName}
            onSaveDisplayName={saveGroupDisplayName}
            roomId={groupRoomId}
            hostUid={groupHostUid}
            roomLink={groupRoomLink}
            isHost={isGroupHost}
            isCohost={isGroupCohost}
            cohostUids={groupCohostUids}
            isBusy={groupRoomBusy}
            roomError={groupRoomError}
            participants={groupParticipants}
            reactions={groupReactions}
            votes={groupVotes}
            canStartRoomSpin={isGroupRoomActive && (isGroupHost || isGroupCohost) && roomManualRestaurantNames.length >= 2 && groupListSyncState === 'saved'}
            onCreateRoom={handleCreateGroupRoom}
            onJoinRoom={handleJoinGroupRoom}
            onLeaveRoom={handleLeaveGroupRoom}
            onStartRoomSpin={handleRequestGroupSpin}
            onSetParticipantCohost={setParticipantCohost}
            onTransferHost={transferHost}
            listNames={groupRoomListNames}
            preferences={groupPreferences}
            onSetPreference={setGroupPreference}
            connected={groupConnected}
            onSendReaction={sendGroupReaction}
            onSetGoingVote={setGroupGoingVote}
            onClearRoomError={clearGroupRoomError}
            showCompletedListReminder={false}
            roomListCount={roomManualRestaurantNames.length}
            latestSpin={groupSpinDisplay && groupCurrentSpin
              ? { spinId: groupCurrentSpin.spinId, relativeText: groupSpinDisplay.relativeText }
              : null}
            onOpenList={() => {}}
            roomStage={groupStage}
            revealedResult={groupStage === 'finished' && groupCurrentSpin && groupSpinDisplay
              ? { spinId: groupCurrentSpin.spinId, winnerName: groupCurrentSpin.winnerName, relativeText: groupSpinDisplay.relativeText }
              : null}
            roomContent={<GroupRoomListEditor
              lists={manualLists} places={roomManualRestaurants} canEdit={canEditGroupList}
              isSpinning={groupStage === 'spinning'} connected={groupConnected}
              syncState={groupListSyncState} syncError={groupRoomError}
              onRetry={() => { void retryRoomList(); }} onAdd={addRoomPlace} onRemove={removeRoomPlace}
              onClear={() => { void clearRoomPlaces(); }} onUseSavedList={useSavedListInRoom}
              onSaveCopy={handleSaveRoomListToManualLists}
              renderNearbyFill={done => <GroupNearbyFill
                deviceLocation={location} locationLoading={locationLoading} locationError={locationError}
                onRequestLocation={requestLocation}
                disabled={!groupConnected || groupStage === 'spinning' || placesBudget.nearbyBlocked}
                onUseNearby={async places => { const shared = await useNearbyInRoom(places); if (shared) done(); return shared; }}
              />}
            />}
            roomWheel={groupListLoaded && (groupWheelRestaurants.length > 0 || groupExternalSpin) && <RouletteWheel
              key={`group-room-${groupRoomId}`} wheelMaxSize="18rem" hubLocked={!isGroupHost && !isGroupCohost}
              restaurants={groupExternalSpin && !groupWheelRestaurants.some(place => place.id === groupExternalSpin.restaurant.id)
                ? [...groupWheelRestaurants, groupExternalSpin.restaurant] : groupWheelRestaurants}
              totalCount={groupWheelRestaurants.length} hideSpinButton resultPresentation="parent"
              onResultRevealed={handleGroupResultRevealed} onSpinComplete={handleGroupWheelComplete}
              isSpinning={isGroupSpinning} setIsSpinning={setIsGroupSpinning}
              canSpin={false} externalSpin={groupExternalSpin}
            />}
            resultActions={groupStage === 'finished' && groupExternalSpin && <GroupResultActions
              key={groupEventKey} restaurant={groupExternalSpin.restaurant}
              isSaved={isFavouriteCheck(groupExternalSpin.restaurant)}
              lastVisitedAt={getLastVisitedAt(groupExternalSpin.restaurant)}
              onSave={() => { void handleSaveFavourite(groupExternalSpin.restaurant, 'manual'); }}
              onLetsGo={handleLetsGo}
              onShare={element => { void handleShareResult(groupExternalSpin.restaurant, element); }}
            />}
          />
        )}

        {/* Challenge + Discover Feed (feature-flagged) - Group screen */}
        {APP_FEATURES.spinChallenge && appTab === 'group' && (
          <section className="py-6 px-4 sm:px-6 lg:px-8 bg-arcade-yellow">
            <div className="max-w-4xl mx-auto">
              <div className="rounded-2xl border-2 border-brand-ink bg-white p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="font-heading text-lg font-bold text-brand-black">7-Day Challenge a Friend</h3>
                  <p className="text-sm text-eatspin-gray-1">Challenge friends to spin daily and compare streak progress.</p>
                </div>
                {challengeId && (
                  <span className="rounded-full bg-brand-orange/10 px-3 py-1 text-xs font-semibold text-brand-orange">
                    Challenge {challengeId}
                  </span>
                )}
              </div>

              {challengeError && (
                <p className="mt-2 text-sm text-eatspin-error">{challengeError}</p>
              )}

              {!challengeId ? (
                <div className="mt-4 grid gap-2 sm:grid-cols-[auto_1fr_auto]">
                  <Button
                    type="button"
                    className="bg-brand-orange text-white hover:bg-brand-orange/90"
                    disabled={challengeBusy}
                    onClick={handleCreateChallenge}
                  >
                    {challengeBusy ? 'Working...' : 'Create 7-day challenge'}
                  </Button>
                  <Input
                    value={challengeJoinInput}
                    onChange={(event) => setChallengeJoinInput(event.target.value)}
                    placeholder="Paste challenge link or code"
                    className="h-11"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    className="border-brand-ink text-brand-black hover:bg-brand-linen"
                    disabled={challengeBusy || !challengeJoinInput.trim()}
                    onClick={handleJoinChallenge}
                  >
                    Join
                  </Button>
                </div>
              ) : (
                <div className="mt-4 space-y-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      className="border-brand-ink text-brand-orange hover:bg-brand-orange/10"
                      onClick={() => { void handleCopyChallengeLink(); }}
                    >
                      Copy invite link
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      className="border-gray-300 text-gray-700 hover:bg-gray-100"
                      onClick={handleLeaveChallenge}
                    >
                      Leave challenge
                    </Button>
                    {challengeMeta && (
                      <span className="text-xs text-eatspin-gray-1">
                        Ends in {Math.max(0, Math.ceil((challengeMeta.endsAt - uiNowMs) / (24 * 60 * 60 * 1000)))} day(s)
                      </span>
                    )}
                  </div>

                  <div className="rounded-xl border-2 border-brand-ink bg-brand-linen/60 px-3 py-2">
                    <p className="text-xs text-eatspin-gray-1">
                      Your completed days: <strong className="text-brand-black">{myChallengeParticipant?.completedDayKeys.length ?? 0}</strong>/7
                    </p>
                  </div>

                  <ul className="space-y-2">
                    {challengeLeaderboard.map((participant) => (
                      <li
                        key={participant.uid}
                        className="flex items-center justify-between rounded-lg border-2 border-brand-ink bg-brand-linen px-3 py-2 text-sm"
                      >
                        <span className="font-medium text-brand-black">
                          {participant.name} {participant.uid === groupAuthUid ? '(You)' : ''}
                        </span>
                        <span className="text-eatspin-gray-1">{participant.completedDayKeys.length}/7 days</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              </div>
            </div>
          </section>
        )}

        {APP_FEATURES.discoverFeed && appTab === 'group' && (
          <section className="py-6 px-4 sm:px-6 lg:px-8 bg-white">
            <div className="max-w-4xl mx-auto">
              <div className="rounded-2xl border-2 border-brand-ink bg-brand-linen/70 p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-heading text-lg font-bold text-brand-black">Discover Feed</h3>
                  <p className="text-sm text-eatspin-gray-1">See what others nearby are spinning right now.</p>
                </div>
                {discoverGeoKey && (
                  <span className="rounded-full bg-white px-2.5 py-1 text-[11px] font-medium text-eatspin-gray-1">
                    Area: {discoverGeoKey}
                  </span>
                )}
              </div>

              {discoverFeedError && (
                <p className="mt-2 text-xs text-eatspin-error">{discoverFeedError}</p>
              )}

              <ul className="mt-3 space-y-2">
                {discoverEvents.length === 0 && (
                  <li className="rounded-lg bg-white px-3 py-2 text-sm text-eatspin-gray-1">
                    No nearby spins yet. Your next spin can kick off the feed.
                  </li>
                )}
                {discoverEvents.map((event) => (
                  <li key={event.id} className="rounded-lg bg-white px-3 py-2 text-sm">
                    <p className="font-medium text-brand-black">
                      Someone nearby spun {event.restaurantName}
                      {event.mealTime !== 'none' ? ` • ${event.mealTime}` : ''}
                    </p>
                    <p className="text-xs text-eatspin-gray-1">{formatSpinTimestamp(event.createdAt)}</p>
                  </li>
                ))}
              </ul>
              </div>
            </div>
          </section>
        )}

        {/* Me screen: level, stats, quest, most visited, food journey, About EatSpin */}
        {appTab === 'me' && (
          <MeScreen
            level={game.level}
            xpIntoLevel={game.xpIntoLevel}
            xpPerLevel={game.xpPerLevel}
            coins={game.coins}
            streak={spinHistorySummary.currentStreak}
            quest={{
              title: game.quest.quest.title,
              rewardXp: game.quest.quest.rewardXp,
              progress: game.quest.progress,
              target: game.quest.quest.target,
              completed: game.quest.completed,
            }}
            mostVisited={rankMostVisited(favourites)}
            history={{
              totalSpins: spinHistorySummary.totalSpins,
              uniqueRestaurants: spinHistorySummary.uniqueRestaurants,
              currentStreak: spinHistorySummary.currentStreak,
              topCategory: spinHistorySummary.topCategory,
              spinsThisMonth: spinHistorySummary.spinsThisMonth,
              recentSpins: spinHistorySummary.recentSpins,
            }}
            onShareWrapped={() => { void handleShareSpinWrapped(); }}
            onStartSpinning={() => handleTabChange('spin')}
          />
        )}
      </main>

      <BottomNav
        activeTab={appTab}
        onTabChange={handleTabChange}
        hasActiveRoom={isGroupRoomActive}
      />

      <ConfirmationDialog request={confirmation} onAnswer={answerConfirmation} onRestoreFocus={restoreConfirmationFocus} />
      <ListSharingDialog
        lists={manualLists}
        open={shareListOpen || incomingShareId !== null}
        incomingId={incomingShareId}
        list={selectedManualList}
        onClose={() => {
          setShareListOpen(false);
          setIncomingShareId(null);
          const url = new URL(window.location.href);
          url.searchParams.delete('list');
          window.history.replaceState(window.history.state, '', url);
        }}
        onImport={(snapshot, openWheel) => {
          const saved = importManualList({ name: snapshot.name, mealTime: snapshot.mealTime,
            restaurants: sharedRestaurants(snapshot, () => crypto.randomUUID()) });
          hasUserSelectedManualListRef.current = true;
          setImportedListToSpin(openWheel ? saved.id : null);
          handleTabChange('list');
          toast.success('Personal copy saved.');
        }}
      />
      {/* Modals */}
      <SubscriptionModal
        isOpen={showSubscription}
        onClose={() => setShowSubscription(false)}
        onSubscribe={handleSubscribe}
      />

      {feedbackPending && (
        <FeedbackPrompt
          restaurantName={feedbackPending.restaurantName}
          open={true}
          onRate={handleFeedbackRate}
          onDidntGo={handleFeedbackDidntGo}
        />
      )}

      <FirstRunOnboarding
        open={showOnboarding}
        onClose={dismissFirstRunOnboarding}
        onRequestLocation={requestLocation}
        onOpenAutoMode={handleOnboardingOpenAutoMode}
      />

      {/* Toasts sit above the fixed bottom tab bar, or above the Result view's pinned buttons while it covers the bar */}
      <Toaster
        offset={{ bottom: 'calc(var(--toast-bottom, var(--bottom-nav-height)) + 16px)' }}
        mobileOffset={{ bottom: 'calc(var(--toast-bottom, var(--bottom-nav-height)) + 12px)' }}
      />
    </div>
  );
}

export default App;
