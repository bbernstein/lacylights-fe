"use client";

import React, {
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
} from "react";
import { createPortal } from "react-dom";
import { useQuery, useMutation } from "@apollo/client";
import { useRouter, useSearchParams, usePathname } from "next/navigation";
import {
  GET_CUE_LIST,
  GET_CUE_LIST_PLAYBACK_STATUS,
  START_CUE_LIST,
  NEXT_CUE,
  PREVIOUS_CUE,
  GO_TO_CUE,
  STOP_CUE_LIST,
  FADE_TO_BLACK,
  CREATE_CUE,
  UPDATE_CUE,
  DELETE_CUE,
  RESUME_CUE_LIST,
  TOGGLE_CUE_SKIP,
} from "@/graphql/cueLists";
import {
  GET_PROJECT_LOOKS,
  DUPLICATE_LOOK,
  ACTIVATE_LOOK,
} from "@/graphql/looks";
import {
  GET_EFFECTS,
  ADD_EFFECT_TO_CUE,
  REMOVE_EFFECT_FROM_CUE,
} from "@/graphql/effects";
import { useCueListPlayback } from "@/hooks/useCueListPlayback";
import { useCueListDataUpdates } from "@/hooks/useCueListDataUpdates";
import { useWebSocket } from "@/contexts/WebSocketContext";
import { useUserMode } from "@/contexts/UserModeContext";
import { Cue } from "@/types";
import {
  convertCueIndexForLocalState,
  calculateNextCueNumber,
  getDuplicateName,
} from "@/utils/cueListHelpers";
import { DEFAULT_FADEOUT_TIME } from "@/constants/playback";
import FadeProgressChart from "./FadeProgressChart";
import { EasingType } from "@/utils/easing";
import AddCueDialog from "./AddCueDialog";
import EditCueDialog from "./EditCueDialog";
import ContextMenu from "./ContextMenu";
import { PencilIcon } from "@heroicons/react/24/outline";
import { shouldIgnoreKeyboardEvent } from "@/utils/keyboardUtils";
import { SkipIndicator } from "./SkipIndicator";
import { useStreamDock } from "@/contexts/StreamDockContext";

interface CueListPlayerProps {
  cueListId: string;
  /** Callback invoked when the cue list data is loaded, providing the cue list name for parent components */
  /** Called with the cue list's name and owning project id once loaded. */
  onCueListLoaded?: (cueListName: string, projectId?: string | null) => void;
}

/**
 * CueListPlayer component provides a streamlined player interface for executing cues in a cue list.
 *
 * This component is the main playback interface for lighting operators, offering:
 * - Sequential cue execution with keyboard controls (Space/Enter for GO)
 * - Visual feedback with fade progress charts and cue state indicators
 * - Context menu for quick cue operations (right-click or long-press on mobile)
 * - Seamless editing workflow with no blackouts during look activation
 * - Looping support for continuous playback
 *
 * @param props - Component props
 * @param props.cueListId - The ID of the cue list to display and control. Can be '__dynamic__' for URL-based routing.
 *
 * @example
 * ```tsx
 * <CueListPlayer cueListId="cue-list-123" />
 * ```
 */
export default function CueListPlayer({
  cueListId: cueListIdProp,
  onCueListLoaded,
}: CueListPlayerProps) {
  // Helper to extract cueListId from URL if needed
  function extractCueListId(cueListIdProp: string): string {
    if (cueListIdProp === "__dynamic__" && typeof window !== "undefined") {
      const pathname = window.location.pathname;
      const match = pathname.match(/\/player\/([^\/]+)/);
      return match?.[1] || cueListIdProp;
    }
    return cueListIdProp;
  }

  const router = useRouter();
  const searchParams = useSearchParams();
  const pathname = usePathname();

  const [actualCueListId, setActualCueListId] = useState<string>(() =>
    extractCueListId(cueListIdProp),
  );
  const containerRef = useRef<HTMLDivElement>(null);
  // Use HTMLDivElement | null to make this a MutableRefObject (can be assigned in callback ref)
  const currentCueRef = useRef<HTMLDivElement | null>(null);
  const isMounted = useRef<boolean>(true);

  // Track whether initial auto-scroll has been performed for this cue list
  // Reset when cue list changes to allow scroll on navigation back to player
  const hasPerformedInitialScroll = useRef<boolean>(false);
  // RAF ID for cleanup when component unmounts or ref is detached
  const scrollRafId = useRef<number | null>(null);
  // Timeout ID for cue change auto-scroll
  const cueChangeScrollTimeoutId = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  // Track previous cue index for auto-scroll to distinguish initial load from cue changes
  // undefined = first render (no scroll from this effect), number = subsequent renders
  const prevCueIndexForAutoScroll = useRef<number | undefined>(undefined);
  // Timeout ID for visibility change scroll
  const visibilityScrollTimeoutId = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  // RAF ID for cue change smooth scroll
  const cueChangeScrollRafId = useRef<number | null>(null);

  // State for the slide-off animation after fade completes
  const [slideOffProgress, setSlideOffProgress] = useState<number>(0);
  const slideOffStartTime = useRef<number | null>(null);
  const slideOffDuration = useRef<number>(0);
  const slideOffAnimationFrame = useRef<number | null>(null);
  const prevCueIndex = useRef<number>(-1);

  // Track the previous cue that's fading out during transition
  const [fadingOutCueIndex, setFadingOutCueIndex] = useState<number | null>(
    null,
  );

  // Add Cue Dialog state
  const [showAddCueDialog, setShowAddCueDialog] = useState(false);
  const [addCueError, setAddCueError] = useState<string | null>(null);

  // Highlight state for cue that was just edited
  const [highlightedCueId, setHighlightedCueId] = useState<string | null>(null);

  // Preview cue index for Stream Dock knob navigation (before button press)
  const [previewCueIndex, setPreviewCueIndex] = useState<number | null>(null);

  // Error state for mutations
  const [mutationError, setMutationError] = useState<string | null>(null);

  // Context menu state
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    cue: Cue;
    cueIndex: number;
  } | null>(null);
  const [showEditCueDialog, setShowEditCueDialog] = useState(false);
  const [editingCue, setEditingCue] = useState<Cue | null>(null);
  const [editCueError, setEditCueError] = useState<string | null>(null);

  // Long-press detection refs
  const longPressTimer = useRef<number | null>(null);
  const touchStart = useRef<{ x: number; y: number } | null>(null);

  // Track mounted state to prevent state updates after unmount
  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);

  // Cleanup longPressTimer on unmount to prevent memory leaks
  useEffect(() => {
    return () => {
      if (longPressTimer.current) {
        clearTimeout(longPressTimer.current);
      }
    };
  }, []);

  useEffect(() => {
    setActualCueListId(extractCueListId(cueListIdProp));
  }, [cueListIdProp]);

  // Reset initial scroll flag when cue list ID changes (e.g., navigating to different cue list)
  // Also cancel any pending scroll operations to prevent stale operations
  useEffect(() => {
    hasPerformedInitialScroll.current = false;
    if (scrollRafId.current !== null) {
      cancelAnimationFrame(scrollRafId.current);
      scrollRafId.current = null;
    }
    if (cueChangeScrollTimeoutId.current !== null) {
      clearTimeout(cueChangeScrollTimeoutId.current);
      cueChangeScrollTimeoutId.current = null;
    }
  }, [actualCueListId]);

  // Reset scroll state when pathname changes (e.g., navigating away and returning to same cue list)
  // This handles the case where Next.js preserves component state during client-side navigation
  useEffect(() => {
    hasPerformedInitialScroll.current = false;
    prevCueIndexForAutoScroll.current = undefined;
    if (scrollRafId.current !== null) {
      cancelAnimationFrame(scrollRafId.current);
      scrollRafId.current = null;
    }
    if (cueChangeScrollTimeoutId.current !== null) {
      clearTimeout(cueChangeScrollTimeoutId.current);
      cueChangeScrollTimeoutId.current = null;
    }
  }, [pathname]);

  // Handle tab visibility changes - scroll to current cue when returning to tab
  useEffect(() => {
    const scrollToCurrentCue = () => {
      visibilityScrollTimeoutId.current = null;
      if (
        currentCueRef.current &&
        currentCueRef.current.isConnected &&
        currentCueRef.current.offsetParent !== null
      ) {
        currentCueRef.current.scrollIntoView({
          behavior: "instant",
          block: "center",
          inline: "nearest",
        });
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        // Clear any pending visibility scroll timeout
        if (visibilityScrollTimeoutId.current !== null) {
          clearTimeout(visibilityScrollTimeoutId.current);
        }
        // Small delay to ensure DOM is ready
        visibilityScrollTimeoutId.current = setTimeout(scrollToCurrentCue, 50);
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      if (visibilityScrollTimeoutId.current !== null) {
        clearTimeout(visibilityScrollTimeoutId.current);
        visibilityScrollTimeoutId.current = null;
      }
    };
  }, []);

  // Cleanup scroll operations on unmount
  useEffect(() => {
    return () => {
      if (scrollRafId.current !== null) {
        cancelAnimationFrame(scrollRafId.current);
      }
      if (cueChangeScrollTimeoutId.current !== null) {
        clearTimeout(cueChangeScrollTimeoutId.current);
      }
      if (cueChangeScrollRafId.current !== null) {
        cancelAnimationFrame(cueChangeScrollRafId.current);
      }
    };
  }, []);

  const cueListId = actualCueListId;
  const isDynamicPlaceholder = cueListId === "__dynamic__";

  // Call all hooks unconditionally (required by React)
  const { playbackStatus } = useCueListPlayback(cueListId);
  // Subscribe to real-time cue list data changes (cue/look name changes, etc.)
  useCueListDataUpdates({ cueListId });
  const { connectionState, isStale, reconnect, ensureConnection } =
    useWebSocket();
  const { canPlayback, canEditContent } = useUserMode();
  const streamDock = useStreamDock();

  const { data: cueListData, loading } = useQuery(GET_CUE_LIST, {
    variables: { id: cueListId },
    skip: isDynamicPlaceholder,
  });

  // Shared refetch configuration for cue list mutations
  const refetchConfig = useMemo(
    () => ({
      refetchQueries: [
        { query: GET_CUE_LIST_PLAYBACK_STATUS, variables: { cueListId } },
      ],
    }),
    [cueListId],
  );

  // Refetch configuration for fadeToBlack (no await needed for global fade)
  const fadeToBlackRefetchConfig = useMemo(
    () => ({
      refetchQueries: [
        { query: GET_CUE_LIST_PLAYBACK_STATUS, variables: { cueListId } },
      ],
    }),
    [cueListId],
  );

  const [startCueList] = useMutation(START_CUE_LIST, refetchConfig);
  const [nextCueMutation] = useMutation(NEXT_CUE, refetchConfig);
  const [previousCueMutation] = useMutation(PREVIOUS_CUE, refetchConfig);
  const [goToCue] = useMutation(GO_TO_CUE, refetchConfig);
  const [stopCueList] = useMutation(STOP_CUE_LIST, refetchConfig);
  const [resumeCueList] = useMutation(RESUME_CUE_LIST, refetchConfig);
  const [fadeToBlack] = useMutation(FADE_TO_BLACK, fadeToBlackRefetchConfig);
  const [createCue] = useMutation(CREATE_CUE);
  const [updateCue] = useMutation(UPDATE_CUE);
  const [deleteCue] = useMutation(DELETE_CUE);
  const [duplicateLook] = useMutation(DUPLICATE_LOOK);
  const [activateLook] = useMutation(ACTIVATE_LOOK);
  const [toggleCueSkip] = useMutation(TOGGLE_CUE_SKIP, {
    refetchQueries: [{ query: GET_CUE_LIST, variables: { id: cueListId } }],
  });

  // Fetch looks for the Add Cue dialog
  const { data: looksData } = useQuery(GET_PROJECT_LOOKS, {
    variables: { projectId: cueListData?.cueList?.project?.id || "" },
    skip: !cueListData?.cueList?.project?.id || isDynamicPlaceholder,
  });

  // Fetch effects for the Edit Cue dialog
  const { data: effectsData } = useQuery(GET_EFFECTS, {
    variables: { projectId: cueListData?.cueList?.project?.id || "" },
    skip: !cueListData?.cueList?.project?.id || isDynamicPlaceholder,
  });

  const [addEffectToCue] = useMutation(ADD_EFFECT_TO_CUE, {
    refetchQueries: [{ query: GET_CUE_LIST, variables: { id: cueListId } }],
  });
  const [removeEffectFromCue] = useMutation(REMOVE_EFFECT_FROM_CUE, {
    refetchQueries: [{ query: GET_CUE_LIST, variables: { id: cueListId } }],
  });

  const cueList = cueListData?.cueList;
  const cues = useMemo(() => cueList?.cues || [], [cueList?.cues]);
  const availableEffects = effectsData?.effects || [];

  // Notify parent component when cue list data is loaded
  useEffect(() => {
    if (cueList?.name && onCueListLoaded) {
      onCueListLoaded(cueList.name, cueList.project?.id ?? null);
    }
  }, [cueList?.name, cueList?.project?.id, onCueListLoaded]);
  const looks = looksData?.project?.looks || [];

  // Get current state from subscription data only
  const currentCueIndex = convertCueIndexForLocalState(
    playbackStatus?.currentCueIndex,
  );
  // isPlaying = look is active on DMX, isFading = fade transition in progress
  const isPlaying = playbackStatus?.isPlaying || false;
  // isPaused = cue list paused (look activated outside cue context), cue index preserved
  const isPaused = playbackStatus?.isPaused || false;
  const isFading = playbackStatus?.isFading || false;
  const fadeProgress = playbackStatus?.fadeProgress ?? 0;

  // Get the current cue - intentionally kept for future use and debugging
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const _currentCue =
    currentCueIndex >= 0 && currentCueIndex < cues.length
      ? cues[currentCueIndex]
      : null;

  // Helper to format time values
  const formatTime = (seconds: number): string => {
    if (seconds < 1) {
      return `${Math.round(seconds * 1000)}ms`;
    }
    if (seconds === Math.floor(seconds)) {
      return `${seconds}s`;
    }
    return `${seconds.toFixed(1)}s`;
  };

  // Calculate next cue with loop support
  const nextCue = useMemo(() => {
    if (currentCueIndex + 1 < cues.length) {
      return cues[currentCueIndex + 1];
    }
    // If on last cue and loop is enabled, next cue is the first cue
    if (
      cueList?.loop &&
      cues.length > 0 &&
      currentCueIndex === cues.length - 1
    ) {
      return cues[0];
    }
    return null;
  }, [currentCueIndex, cues, cueList?.loop]);

  // Display all cues with proper state indicators
  const displayCues = useMemo(() => {
    // Determine if first cue should be marked as "next" due to loop
    const isLoopingToFirst =
      cueList?.loop && currentCueIndex === cues.length - 1;

    return cues.map((cue: Cue, i: number) => {
      // Only mark immediate previous (one before current)
      const isPrevious = i === currentCueIndex - 1;

      // Only mark immediate next (one after current, or first if looping from last)
      const isNext = i === currentCueIndex + 1 || (isLoopingToFirst && i === 0);

      // Mark as preview if this is the preview cue index (Stream Dock knob navigation)
      const isPreview = previewCueIndex !== null && i === previewCueIndex;

      return {
        cue,
        index: i,
        isCurrent: i === currentCueIndex,
        isPrevious,
        isNext,
        isPreview,
      };
    });
  }, [currentCueIndex, cues, cueList?.loop, previewCueIndex]);

  // Callback ref for storing reference to current cue element
  // Also handles initial scroll when node is attached and we haven't scrolled yet
  const currentCueCallbackRef = useCallback((node: HTMLDivElement | null) => {
    // Store the ref for use by scrolling logic and scrollToLiveCue button
    currentCueRef.current = node;

    // Perform initial scroll when we get a node and haven't scrolled yet
    // This handles the case where the useEffect timeout fires before the ref is set
    if (
      node &&
      !hasPerformedInitialScroll.current &&
      node.isConnected &&
      node.offsetParent !== null
    ) {
      hasPerformedInitialScroll.current = true;

      // Cancel any pending RAF from the useEffect
      if (scrollRafId.current !== null) {
        cancelAnimationFrame(scrollRafId.current);
      }

      scrollRafId.current = requestAnimationFrame(() => {
        scrollRafId.current = null;
        node.scrollIntoView({
          behavior: "instant",
          block: "center",
          inline: "nearest",
        });
      });
    }
  }, []);

  // Effect to handle initial scroll when returning to the page or on first load
  // This runs after render and handles the scroll logic separately from the ref callback
  useEffect(() => {
    // Skip if we've already scrolled or no valid cue
    if (
      hasPerformedInitialScroll.current ||
      currentCueIndex < 0 ||
      cues.length === 0
    ) {
      return;
    }

    // Small delay to ensure the DOM is updated and ref is set
    const scrollTimer = setTimeout(() => {
      if (
        currentCueRef.current &&
        currentCueRef.current.isConnected &&
        currentCueRef.current.offsetParent !== null &&
        !hasPerformedInitialScroll.current
      ) {
        hasPerformedInitialScroll.current = true;

        // Cancel any pending RAF
        if (scrollRafId.current !== null) {
          cancelAnimationFrame(scrollRafId.current);
        }

        scrollRafId.current = requestAnimationFrame(() => {
          scrollRafId.current = null;
          currentCueRef.current?.scrollIntoView({
            behavior: "instant",
            block: "center",
            inline: "nearest",
          });
        });
      }
    }, 50);

    return () => {
      clearTimeout(scrollTimer);
    };
  }, [currentCueIndex, cues.length]);

  // Track cue changes and fade-out visualization for previous cue
  useEffect(() => {
    // Handle cue change - track the previous cue for fade-out visualization
    if (currentCueIndex !== prevCueIndex.current) {
      setSlideOffProgress(0);
      slideOffStartTime.current = null;

      // If there was a previous cue, mark it as fading out
      if (prevCueIndex.current >= 0) {
        setFadingOutCueIndex(prevCueIndex.current);
      }

      prevCueIndex.current = currentCueIndex;
      return;
    }

    // Clear the fading out cue when current cue's fade completes (isFading becomes false)
    if (!isFading && fadingOutCueIndex !== null) {
      setFadingOutCueIndex(null);
    }
  }, [currentCueIndex, isFading, fadingOutCueIndex]);

  // Auto-scroll to keep current cue visible when it changes during playback
  // This ensures users don't need to manually scroll or click "scroll to live cue"
  // Note: Initial scroll is handled by the callback ref (instant), this handles subsequent changes (smooth)
  useEffect(() => {
    // Cleanup any pending scroll timeout
    if (cueChangeScrollTimeoutId.current !== null) {
      clearTimeout(cueChangeScrollTimeoutId.current);
      cueChangeScrollTimeoutId.current = null;
    }

    // On first render, just record the value - don't scroll (callback ref handles initial scroll)
    if (prevCueIndexForAutoScroll.current === undefined) {
      prevCueIndexForAutoScroll.current = currentCueIndex;
      return;
    }

    // If cue index hasn't actually changed, don't scroll
    if (currentCueIndex === prevCueIndexForAutoScroll.current) {
      return;
    }

    // Update tracked value
    const previousValue = prevCueIndexForAutoScroll.current;
    prevCueIndexForAutoScroll.current = currentCueIndex;

    // Only auto-scroll if there's a valid current cue and we had a valid previous cue
    // This ensures we only scroll on actual cue changes during playback
    if (currentCueIndex >= 0 && previousValue >= 0) {
      // Small delay to ensure the DOM has updated with the new current cue ref
      cueChangeScrollTimeoutId.current = setTimeout(() => {
        cueChangeScrollTimeoutId.current = null;
        if (
          currentCueRef.current &&
          currentCueRef.current.isConnected &&
          currentCueRef.current.offsetParent !== null
        ) {
          // Cancel any pending RAF before scheduling new one
          if (cueChangeScrollRafId.current !== null) {
            cancelAnimationFrame(cueChangeScrollRafId.current);
          }
          cueChangeScrollRafId.current = requestAnimationFrame(() => {
            cueChangeScrollRafId.current = null;
            currentCueRef.current?.scrollIntoView({
              behavior: "smooth",
              block: "center",
              inline: "nearest",
            });
          });
        }
      }, 100);
    }

    return () => {
      if (cueChangeScrollTimeoutId.current !== null) {
        clearTimeout(cueChangeScrollTimeoutId.current);
        cueChangeScrollTimeoutId.current = null;
      }
      if (cueChangeScrollRafId.current !== null) {
        cancelAnimationFrame(cueChangeScrollRafId.current);
        cueChangeScrollRafId.current = null;
      }
    };
  }, [currentCueIndex]);

  // Slide-off animation: after fade completes, animate the curve sliding off to the left
  useEffect(() => {
    // Cleanup function for animation frame
    const cleanup = () => {
      if (slideOffAnimationFrame.current !== null) {
        cancelAnimationFrame(slideOffAnimationFrame.current);
        slideOffAnimationFrame.current = null;
      }
    };

    // Start slide-off when fade completes (isFading changes from true to false)
    if (
      !isFading &&
      isPlaying &&
      currentCueIndex >= 0 &&
      currentCueIndex < cues.length
    ) {
      // Only start if not already animating
      if (slideOffStartTime.current === null) {
        const currentCueData = cues[currentCueIndex];
        slideOffDuration.current = currentCueData.fadeInTime * 1000; // Same duration as fade-in
        slideOffStartTime.current = performance.now();
        setSlideOffProgress(0);

        const animate = (timestamp: number) => {
          if (slideOffStartTime.current === null || !isMounted.current) return;

          const elapsed = timestamp - slideOffStartTime.current;
          const progress = Math.min(
            100,
            (elapsed / slideOffDuration.current) * 100,
          );

          if (isMounted.current) {
            setSlideOffProgress(progress);
          }

          if (progress < 100 && isMounted.current) {
            slideOffAnimationFrame.current = requestAnimationFrame(animate);
          } else {
            slideOffAnimationFrame.current = null;
          }
        };

        slideOffAnimationFrame.current = requestAnimationFrame(animate);
      }
    }

    // Reset slide-off when a new fade starts
    if (isFading && slideOffProgress > 0) {
      cleanup();
      setSlideOffProgress(0);
      slideOffStartTime.current = null;
    }

    return cleanup;
  }, [isFading, isPlaying, currentCueIndex, cues, slideOffProgress]);

  // Memoize the disable condition to avoid repetition
  // When loop is enabled, GO button should always work (even at last cue)
  const isGoDisabled = useMemo(() => {
    if (cues.length === 0) return true;
    if (cueList?.loop) return false; // Loop enabled, always allow GO
    return currentCueIndex >= cues.length - 1 && currentCueIndex !== -1;
  }, [cues.length, currentCueIndex, cueList?.loop]);

  // Handle highlight parameter from URL (when returning from look editor)
  useEffect(() => {
    const highlightCueNumber = searchParams.get("highlightCue");
    if (highlightCueNumber && cues.length > 0) {
      const cueToHighlight = cues.find(
        (c: Cue) => c.cueNumber === parseFloat(highlightCueNumber),
      );
      if (cueToHighlight) {
        setHighlightedCueId(cueToHighlight.id);

        // Remove highlight after 2 seconds
        const timeout = setTimeout(() => {
          setHighlightedCueId(null);
        }, 2000);

        return () => clearTimeout(timeout);
      }
    }
  }, [searchParams, cues]);

  // Handle Add Cue
  const handleAddCue = useCallback(
    async (params: {
      cueNumber: number;
      name: string;
      lookId: string;
      createCopy: boolean;
      fadeInTime: number;
      fadeOutTime: number;
      followTime?: number;
      action: "edit" | "stay";
    }) => {
      if (!cueList) return;

      try {
        // Duplicate look if requested
        let targetLookId = params.lookId;
        if (params.createCopy) {
          const duplicateResult = await duplicateLook({
            variables: { id: params.lookId },
          });
          targetLookId =
            duplicateResult.data?.duplicateLook?.id || params.lookId;
        }

        // Create the cue
        const createResult = await createCue({
          variables: {
            input: {
              cueNumber: params.cueNumber,
              name: params.name,
              cueListId: cueList.id,
              lookId: targetLookId,
              fadeInTime: params.fadeInTime,
              fadeOutTime: params.fadeOutTime,
              followTime: params.followTime,
            },
          },
          refetchQueries: [
            { query: GET_CUE_LIST, variables: { id: cueList.id } },
          ],
        });

        const newCueId = createResult.data?.createCue?.id;

        if (params.action === "edit" && targetLookId) {
          // Activate the look before navigation to prevent blackout
          await activateLook({
            variables: { lookId: targetLookId },
          });

          // Navigate to look editor in layout mode
          router.push(
            `/looks/${targetLookId}/edit?mode=layout&fromPlayer=true&cueListId=${cueList.id}&returnCueNumber=${params.cueNumber}`,
          );
        }

        // If action is 'stay', the dialog will close and the cue list will refetch
        // The new cue will appear in the list
        if (params.action === "stay" && newCueId) {
          // Optionally highlight the new cue
          setHighlightedCueId(newCueId);
          setTimeout(() => setHighlightedCueId(null), 2000);
        }
      } catch (error) {
        console.error("Failed to add cue:", error);
        const errorMessage =
          error instanceof Error ? error.message : "Failed to create cue";
        setAddCueError(errorMessage);
        // Don't close dialog - user can retry or cancel
        return;
      }
    },
    [cueList, createCue, duplicateLook, activateLook, router],
  );

  const handleGo = useCallback(async () => {
    if (!cueList || !canPlayback) return;

    // Wait for WebSocket to be connected before mutation, so we receive real-time updates
    await ensureConnection();

    // Guard against component unmount during ensureConnection
    if (!isMounted.current) return;

    // If paused, resume the current cue (snap to look instantly)
    if (isPaused && currentCueIndex >= 0) {
      await resumeCueList({
        variables: {
          cueListId: cueList.id,
        },
      });
      return;
    }

    if (currentCueIndex === -1 && cues.length > 0) {
      await startCueList({
        variables: {
          cueListId: cueList.id,
          startFromCue: 0,
        },
      });
    } else if (nextCue) {
      await nextCueMutation({
        variables: {
          cueListId: cueList.id,
          fadeInTime: nextCue.fadeInTime,
        },
      });
    }
  }, [
    currentCueIndex,
    cues,
    cueList,
    startCueList,
    nextCueMutation,
    resumeCueList,
    nextCue,
    isPaused,
    ensureConnection,
    canPlayback,
  ]);

  const handlePrevious = useCallback(async () => {
    if (!cueList || currentCueIndex <= 0 || !canPlayback) return;

    // Wait for WebSocket to be connected before mutation, so we receive real-time updates
    await ensureConnection();

    // Guard against component unmount during ensureConnection
    if (!isMounted.current) return;

    await previousCueMutation({
      variables: {
        cueListId: cueList.id,
        fadeInTime: cues[currentCueIndex - 1]?.fadeInTime,
      },
    });
  }, [previousCueMutation, cueList, currentCueIndex, cues, ensureConnection, canPlayback]);

  const handleStop = useCallback(async () => {
    if (!cueList || !canPlayback) return;

    // Wait for WebSocket to be connected before mutation, so we receive real-time updates
    await ensureConnection();

    // Guard against component unmount during ensureConnection
    if (!isMounted.current) return;

    await stopCueList({
      variables: {
        cueListId: cueList.id,
      },
    });

    await fadeToBlack({
      variables: {
        fadeOutTime: DEFAULT_FADEOUT_TIME,
      },
    });
  }, [cueList, stopCueList, fadeToBlack, ensureConnection, canPlayback]);

  /**
   * Scrolls the current live cue into view, centered in the viewport.
   * Used when user clicks the "scroll to live" button, clicks on the current cue's
   * progress dot, or clicks on the live cue in the list.
   */
  const scrollToLiveCue = useCallback(() => {
    if (currentCueRef.current && currentCueIndex >= 0) {
      currentCueRef.current.scrollIntoView({
        behavior: "smooth",
        block: "center",
        inline: "nearest",
      });
    }
  }, [currentCueIndex]);

  // Context menu handlers
  const handleCueContextMenu = useCallback(
    (e: React.MouseEvent, cue: Cue, index: number) => {
      e.preventDefault();
      e.stopPropagation();
      setContextMenu({
        x: e.clientX,
        y: e.clientY,
        cue,
        cueIndex: index,
      });
    },
    [],
  );

  // Long-press detection
  const startLongPressDetection = useCallback(
    (x: number, y: number, cue: Cue, index: number) => {
      touchStart.current = { x, y };
      longPressTimer.current = window.setTimeout(() => {
        if ("vibrate" in navigator) {
          navigator.vibrate(50);
        }
        setContextMenu({ x, y, cue, cueIndex: index });
      }, 500);
    },
    [],
  );

  const cancelLongPress = useCallback(() => {
    if (longPressTimer.current) {
      clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
    touchStart.current = null;
  }, []);

  // Touch handlers
  const handleTouchStart = useCallback(
    (e: React.TouchEvent, cue: Cue, index: number) => {
      const touch = e.touches[0];
      // Note: Don't call e.preventDefault() here - it interferes with iOS Safari's
      // touch event routing and can cause touches to "pass through" to wrong elements.
      // Text selection is already prevented via CSS (select-none class on cue items).
      startLongPressDetection(touch.clientX, touch.clientY, cue, index);
    },
    [startLongPressDetection],
  );

  const handleTouchMove = useCallback(
    (e: React.TouchEvent) => {
      if (!touchStart.current) return;
      const touch = e.touches[0];
      const dx = Math.abs(touch.clientX - touchStart.current.x);
      const dy = Math.abs(touch.clientY - touchStart.current.y);
      if (dx > 10 || dy > 10) {
        cancelLongPress();
      }
    },
    [cancelLongPress],
  );

  const handleTouchEnd = useCallback(() => {
    cancelLongPress();
  }, [cancelLongPress]);

  /**
   * Hurry up: Complete the current fade instantly.
   * Only active when a cue is currently fading in.
   */
  const handleHurryUp = useCallback(async () => {
    if (
      !cueList ||
      !isFading ||
      currentCueIndex < 0 ||
      currentCueIndex >= cues.length ||
      !canPlayback
    )
      return;

    // Wait for WebSocket to be connected before mutation
    await ensureConnection();

    // Guard against component unmount during ensureConnection
    if (!isMounted.current) return;

    await goToCue({
      variables: {
        cueListId: cueList.id,
        cueIndex: currentCueIndex,
        fadeInTime: 0, // Complete instantly
      },
    });
  }, [
    goToCue,
    cueList,
    isFading,
    currentCueIndex,
    cues.length,
    ensureConnection,
    canPlayback,
  ]);

  // Keep editingCue in sync with cues data (for real-time effect updates)
  useEffect(() => {
    if (editingCue && cues.length > 0) {
      const updatedCue = cues.find((c: Cue) => c.id === editingCue.id);
      if (updatedCue && updatedCue !== editingCue) {
        setEditingCue(updatedCue);
      }
    }
  }, [cues, editingCue]);

  // Context menu option handlers
  const handleEditCue = useCallback(() => {
    if (!contextMenu) return;
    setEditingCue(contextMenu.cue);
    setShowEditCueDialog(true);
    setContextMenu(null);
  }, [contextMenu]);

  const handleContextMenuEditLook = useCallback(
    async (cue: Cue) => {
      try {
        // Activate look to prevent blackout
        await activateLook({
          variables: { lookId: cue.look.id },
        });
        // Navigate to look editor with fromPlayer params
        router.push(
          `/looks/${cue.look.id}/edit?mode=layout&fromPlayer=true&cueListId=${cueListId}&returnCueNumber=${cue.cueNumber}`,
        );
        setContextMenu(null);
      } catch (error) {
        console.error("Failed to activate look:", error);
        const errorMessage =
          error instanceof Error
            ? error.message
            : "Failed to activate look for editing";
        setMutationError(errorMessage);
        setTimeout(() => setMutationError(null), 5000);
        setContextMenu(null);
      }
    },
    [activateLook, router, cueListId],
  );

  const handleDuplicateCue = useCallback(async () => {
    if (!contextMenu || !cueList) return;
    const { cue } = contextMenu;

    try {
      // Duplicate the look
      const duplicateResult = await duplicateLook({
        variables: { id: cue.look.id },
      });
      const newLookId = duplicateResult.data?.duplicateLook?.id;

      // Calculate new cue number that fits after the current cue
      const allCueNumbers = cueList.cues.map((c: Cue) => c.cueNumber);
      const newCueNumber = calculateNextCueNumber(cue.cueNumber, allCueNumbers);
      const newName = getDuplicateName(
        cue.name,
        cueList.cues.map((c: Cue) => c.name),
      );
      await createCue({
        variables: {
          input: {
            cueNumber: newCueNumber,
            name: newName,
            cueListId: cueList.id,
            lookId: newLookId || cue.look.id,
            fadeInTime: cue.fadeInTime,
            fadeOutTime: cue.fadeOutTime,
            followTime: cue.followTime,
          },
        },
        refetchQueries: [
          { query: GET_CUE_LIST, variables: { id: cueList.id } },
        ],
      });
    } catch (error) {
      console.error("Failed to duplicate cue:", error);
      const errorMessage =
        error instanceof Error ? error.message : "Failed to duplicate cue";
      setMutationError(errorMessage);
      // Auto-clear error after 5 seconds
      setTimeout(() => setMutationError(null), 5000);
    }
    setContextMenu(null);
  }, [contextMenu, cueList, duplicateLook, createCue]);

  const handleAddCueFromContextMenu = useCallback(() => {
    if (!contextMenu) return;
    setShowAddCueDialog(true);
    setContextMenu(null);
  }, [contextMenu]);

  const handleContextMenuDeleteCue = useCallback(async () => {
    if (!contextMenu) return;
    const { cue } = contextMenu;

    if (window.confirm(`Delete cue "${cue.name}"?`)) {
      try {
        await deleteCue({
          variables: { id: cue.id },
          refetchQueries: [
            { query: GET_CUE_LIST, variables: { id: cueListId } },
          ],
        });
      } catch (error) {
        console.error("Failed to delete cue:", error);
        const errorMessage =
          error instanceof Error ? error.message : "Failed to delete cue";
        setMutationError(errorMessage);
        setTimeout(() => setMutationError(null), 5000);
      }
    }
    setContextMenu(null);
  }, [contextMenu, deleteCue, cueListId]);

  const handleToggleCueSkip = useCallback(() => {
    if (!contextMenu) return;
    toggleCueSkip({ variables: { cueId: contextMenu.cue.id } });
    setContextMenu(null);
  }, [contextMenu, toggleCueSkip]);

  // EditCueDialog update handler
  const handleEditCueDialogUpdate = useCallback(
    async (params: {
      cueId: string;
      cueNumber?: number;
      name?: string;
      lookId?: string;
      fadeInTime?: number;
      fadeOutTime?: number;
      followTime?: number | null;
      action: "edit-look" | "stay";
    }) => {
      try {
        // Update the cue
        await updateCue({
          variables: {
            id: params.cueId,
            input: {
              name: params.name,
              cueNumber: params.cueNumber,
              cueListId: cueList?.id,
              lookId: params.lookId,
              fadeInTime: params.fadeInTime,
              fadeOutTime: params.fadeOutTime,
              followTime: params.followTime,
            },
          },
          refetchQueries: [
            { query: GET_CUE_LIST, variables: { id: cueListId } },
          ],
        });

        if (params.action === "edit-look" && params.lookId) {
          // Activate look and navigate to editor
          await activateLook({
            variables: { lookId: params.lookId },
          });
          router.push(
            `/looks/${params.lookId}/edit?mode=layout&fromPlayer=true&cueListId=${cueListId}&returnCueNumber=${params.cueNumber}`,
          );
        }

        setShowEditCueDialog(false);
        setEditingCue(null);
        setEditCueError(null);
      } catch (error) {
        console.error("Failed to update cue:", error);
        const errorMessage =
          error instanceof Error ? error.message : "Failed to update cue";
        setEditCueError(errorMessage);
        // Don't close dialog - user can retry or cancel
        return;
      }
    },
    [cueList, cueListId, updateCue, activateLook, router],
  );

  // Handler for adding effect to cue
  const handleAddEffectToCue = useCallback(
    async (effectId: string, intensity?: number, speed?: number) => {
      if (!editingCue) return;
      try {
        await addEffectToCue({
          variables: {
            input: {
              cueId: editingCue.id,
              effectId,
              intensity: intensity ?? 100,
              speed: speed ?? 1.0,
            },
          },
        });
        // Refetch will update editingCue through the cue list data
      } catch (error) {
        console.error("Failed to add effect to cue:", error);
        const errorMessage =
          error instanceof Error ? error.message : "Failed to add effect";
        setEditCueError(errorMessage);
      }
    },
    [editingCue, addEffectToCue],
  );

  // Handler for removing effect from cue
  const handleRemoveEffectFromCue = useCallback(
    async (effectId: string) => {
      if (!editingCue) return;
      try {
        await removeEffectFromCue({
          variables: {
            cueId: editingCue.id,
            effectId,
          },
        });
        // Refetch will update editingCue through the cue list data
      } catch (error) {
        console.error("Failed to remove effect from cue:", error);
        const errorMessage =
          error instanceof Error ? error.message : "Failed to remove effect";
        setEditCueError(errorMessage);
      }
    },
    [editingCue, removeEffectFromCue],
  );

  const handleJumpToCue = useCallback(
    async (index: number) => {
      if (!cueList || index < 0 || index >= cues.length || !canPlayback) return;

      // Clear preview highlight when actually jumping to a cue
      setPreviewCueIndex(null);

      // Wait for WebSocket to be connected before mutation, so we receive real-time updates
      await ensureConnection();

      // Guard against component unmount during ensureConnection
      if (!isMounted.current) return;

      // If clicking on the paused current cue, resume it (snap instantly)
      if (isPaused && index === currentCueIndex) {
        await resumeCueList({
          variables: {
            cueListId: cueList.id,
          },
        });
        return;
      }

      const cue = cues[index];
      await goToCue({
        variables: {
          cueListId: cueList.id,
          cueIndex: index,
          fadeInTime: cue.fadeInTime,
        },
      });
    },
    [
      goToCue,
      cueList,
      cues,
      ensureConnection,
      isPaused,
      currentCueIndex,
      resumeCueList,
      canPlayback,
    ],
  );

  // Stream Dock: highlight/preview a cue without jumping to it (for knob navigation)
  const handleHighlightCue = useCallback(
    (index: number) => {
      if (index < 0 || index >= cues.length) {
        setPreviewCueIndex(null);
        return;
      }
      setPreviewCueIndex(index);
    },
    [cues.length],
  );

  // Stream Dock: dedicated fade-to-black handler (separate from stop)
  const handleFadeToBlack = useCallback(async () => {
    if (!canPlayback) return;
    await ensureConnection();
    if (!isMounted.current) return;
    await fadeToBlack({ variables: { fadeOutTime: DEFAULT_FADEOUT_TIME } });
  }, [fadeToBlack, ensureConnection, canPlayback]);

  // Stream Dock: edit the look assigned to the current cue (navigates to look editor)
  const handleEditLook = useCallback(async () => {
    if (currentCueIndex < 0 || currentCueIndex >= cues.length) return;
    const cue = cues[currentCueIndex];
    if (!cue?.look?.id) return;
    await handleContextMenuEditLook(cue);
  }, [currentCueIndex, cues, handleContextMenuEditLook]);

  // Stream Dock integration: register command handlers and publish playback state
  useEffect(() => {
    streamDock.registerCuePlayerHandlers({
      handleGo,
      handlePrevious,
      handleStop,
      handleHurryUp,
      handleJumpToCue,
      handleHighlightCue,
      handleFadeToBlack,
      handleEditLook,
    });
    return () => streamDock.registerCuePlayerHandlers(null);
  }, [streamDock, handleGo, handlePrevious, handleStop, handleHurryUp, handleJumpToCue, handleHighlightCue, handleFadeToBlack, handleEditLook]);

  // Stream Dock: publish cue list playback state whenever it changes
  useEffect(() => {
    if (!cueList || !playbackStatus) {
      streamDock.publishCueListState(null);
      return;
    }
    streamDock.publishCueListState({
      id: cueList.id,
      name: cueList.name,
      currentCueIndex,
      totalCues: cues.length,
      currentCueName: currentCueIndex >= 0 && currentCueIndex < cues.length
        ? cues[currentCueIndex].name
        : '',
      isPlaying,
      isPaused,
      isFading,
      fadeProgress,
      canGo: !isGoDisabled || isPaused,
      canPrev: currentCueIndex > 0,
      canStop: canPlayback,
    });
  }, [streamDock, cueList, playbackStatus, currentCueIndex, cues, isPlaying, isPaused, isFading, fadeProgress, isGoDisabled, canPlayback]);

  // Clear cue list state on unmount only (not on every dependency change)
  useEffect(() => {
    return () => { streamDock.publishCueListState(null); };
  }, [streamDock]);

  const handleKeyPress = useCallback(
    (e: KeyboardEvent) => {
      // Ignore keyboard events when user is typing in input fields
      if (shouldIgnoreKeyboardEvent(e)) {
        return;
      }

      switch (e.key) {
        case " ":
        case "Enter":
          e.preventDefault();
          handleGo();
          break;
        case "ArrowLeft":
          e.preventDefault();
          handlePrevious();
          break;
        case "ArrowRight":
          e.preventDefault();
          if (nextCue) {
            handleGo();
          }
          break;
        case "Escape":
          e.preventDefault();
          handleStop();
          break;
      }
    },
    [handleGo, handlePrevious, handleStop, nextCue],
  );

  useEffect(() => {
    window.addEventListener("keydown", handleKeyPress);
    return () => window.removeEventListener("keydown", handleKeyPress);
  }, [handleKeyPress]);

  if (loading || isDynamicPlaceholder) {
    return (
      <div className="flex items-center justify-center h-full bg-gray-900 text-white">
        <p>Loading...</p>
      </div>
    );
  }

  if (!cueList) {
    return (
      <div className="flex items-center justify-center h-full bg-gray-900 text-white">
        <p>Cue list not found</p>
      </div>
    );
  }

  return (
    <div className="absolute inset-0 bg-gray-900 text-white flex flex-col">
      {/* Connection status indicator - compact bar when disconnected */}
      {(connectionState !== "connected" || isStale) && (
        <div className="bg-gray-800 px-4 py-2 border-b border-gray-700 flex items-center justify-center space-x-2">
          <div
            className={`w-2.5 h-2.5 rounded-full ${
              connectionState === "connected" && isStale
                ? "bg-yellow-500"
                : connectionState === "reconnecting"
                  ? "bg-orange-500 animate-pulse"
                  : "bg-red-500"
            }`}
            role="img"
            aria-label={
              connectionState === "connected" && isStale
                ? "Stale - no recent updates"
                : connectionState === "reconnecting"
                  ? "Reconnecting..."
                  : "Disconnected"
            }
          />
          <span className="text-xs text-gray-400">
            {connectionState === "reconnecting"
              ? "Reconnecting..."
              : isStale
                ? "Connection stale"
                : "Disconnected"}
          </span>
          <button
            onClick={reconnect}
            className="text-xs px-2 py-1 rounded bg-gray-700 hover:bg-gray-600 text-gray-300 hover:text-white transition-colors"
            title="Reconnect to receive real-time updates"
            aria-label="Reconnect WebSocket"
          >
            Reconnect
          </button>
        </div>
      )}

      {/* Cue Display - shows all cues with auto-scroll to current */}
      <div
        ref={containerRef}
        className="flex-1 flex flex-col items-center p-6 overflow-y-auto"
      >
        {displayCues.length > 0 ? (
          <div className="w-full max-w-2xl space-y-3">
            {displayCues.map(
              ({
                cue,
                index,
                isCurrent,
                isPrevious,
                isNext,
                isPreview,
              }: {
                cue: Cue;
                index: number;
                isCurrent: boolean;
                isPrevious: boolean;
                isNext: boolean;
                isPreview: boolean;
              }) => (
                <div
                  key={cue.id}
                  ref={isCurrent ? currentCueCallbackRef : null}
                  className={`relative rounded-lg p-4 border transition-all duration-200 overflow-hidden select-none cursor-pointer ${
                    // First determine the base styling from cue state
                    (() => {
                      // Highlight state always takes precedence for border
                      const isHighlighted = cue.id === highlightedCueId;

                      // Skip styling: show skip appearance but preserve highlight border if present
                      if (cue.skip) {
                        const skipBase =
                          "bg-gray-800/30 opacity-50 hover:opacity-70";
                        if (isHighlighted) {
                          return `${skipBase} border-yellow-500 border-2 shadow-lg animate-pulse`;
                        }
                        return `${skipBase} border-gray-600 border-l-4 border-l-gray-500`;
                      }

                      // Non-skipped cue styling
                      if (isHighlighted) {
                        return "bg-gray-700 border-yellow-500 border-2 shadow-lg animate-pulse";
                      }
                      // Preview cue (Stream Dock knob navigation) - highlighted but not yet selected
                      if (isPreview) {
                        return "bg-gray-700/70 border-blue-400 border-2 scale-[1.01] shadow-md ring-2 ring-blue-400/50";
                      }
                      if (isCurrent && isPaused) {
                        return "bg-gray-700 border-amber-500 border-2 scale-[1.02] shadow-lg";
                      }
                      if (isCurrent) {
                        return "bg-gray-700 border-green-500 border-2 scale-[1.02] shadow-lg";
                      }
                      if (isPrevious) {
                        return "bg-gray-800/50 border-gray-600 opacity-60 hover:bg-gray-700/70";
                      }
                      if (isNext) {
                        return "bg-gray-800/70 border-gray-600 opacity-80 hover:bg-gray-700/70";
                      }
                      return "bg-gray-800 border-gray-700 hover:bg-gray-700/70";
                    })()
                  }`}
                  onClick={() => {
                    if (isCurrent) {
                      scrollToLiveCue();
                    } else {
                      handleJumpToCue(index);
                    }
                  }}
                  onContextMenu={(e) => handleCueContextMenu(e, cue, index)}
                  onTouchStart={(e) => handleTouchStart(e, cue, index)}
                  onTouchMove={handleTouchMove}
                  onTouchEnd={handleTouchEnd}
                >
                  {/* Fade progress chart as full background for current cue */}
                  {/* Show when look is playing (active on DMX), with progress during fade or 100% when holding */}
                  {isCurrent && isPlaying && (
                    <div className="absolute inset-0 opacity-30">
                      <FadeProgressChart
                        progress={isFading ? fadeProgress : 100}
                        slideOffProgress={!isFading ? slideOffProgress : 0}
                        easingType={
                          (cue.easingType as EasingType) || "EASE_IN_OUT_SINE"
                        }
                        className="w-full h-full"
                      />
                    </div>
                  )}

                  {/* Fade-out chart for previous cue during transition */}
                  {/* Shows inverted progress (100% → 0%) as new cue fades in */}
                  {fadingOutCueIndex === index && isFading && (
                    <div className="absolute inset-0 opacity-30">
                      <FadeProgressChart
                        progress={100 - fadeProgress}
                        easingType={
                          (cue.easingType as EasingType) || "EASE_IN_OUT_SINE"
                        }
                        className="w-full h-full"
                        variant="fadeOut"
                      />
                    </div>
                  )}

                  <div className="relative z-10 flex items-center justify-between">
                    <div className="flex items-center space-x-4">
                      <div
                        className={`text-2xl font-bold flex items-center ${
                          cue.skip
                            ? "text-gray-500"
                            : isPreview
                              ? "text-blue-400"
                              : isCurrent && isPaused
                                ? "text-amber-400"
                                : isCurrent
                                  ? "text-green-400"
                                  : "text-gray-300"
                        }`}
                      >
                        {cue.cueNumber}
                        {cue.skip && (
                          <SkipIndicator size="md" className="ml-2" />
                        )}
                      </div>
                      <div className="flex-1">
                        <div
                          className={`text-lg ${
                            cue.skip
                              ? "text-gray-500 line-through"
                              : isPreview
                                ? "text-blue-100"
                                : isCurrent
                                  ? "text-white"
                                  : "text-gray-300"
                          }`}
                        >
                          {cue.name}
                        </div>
                        <div
                          className={`text-sm ${
                            cue.skip
                              ? "text-gray-600"
                              : isPreview
                                ? "text-blue-200"
                                : isCurrent
                                  ? "text-gray-300"
                                  : "text-gray-500"
                          }`}
                        >
                          Look: {cue.look.name}
                        </div>
                        {/* Timing info */}
                        <div
                          className={`text-xs mt-1 flex gap-3 ${isCurrent ? "text-gray-400" : "text-gray-600"}`}
                        >
                          <span>In: {formatTime(cue.fadeInTime)}</span>
                          <span>Out: {formatTime(cue.fadeOutTime)}</span>
                          {cue.followTime !== undefined &&
                            cue.followTime > 0 && (
                              <span className="text-blue-400">
                                Follow: {formatTime(cue.followTime)}
                              </span>
                            )}
                          {/* Effects indicator */}
                          {cue.effects && cue.effects.length > 0 && (
                            <span className="text-purple-400 flex items-center gap-1" title={`${cue.effects.length} effect${cue.effects.length > 1 ? 's' : ''} attached`}>
                              <svg
                                className="w-3 h-3"
                                fill="none"
                                stroke="currentColor"
                                viewBox="0 0 24 24"
                              >
                                <path
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                  strokeWidth={2}
                                  d="M13 10V3L4 14h7v7l9-11h-7z"
                                />
                              </svg>
                              {cue.effects.length > 1 && <span>×{cue.effects.length}</span>}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              ),
            )}
          </div>
        ) : (
          <div className="text-2xl text-gray-400 text-center">
            {cues.length > 0 ? "Ready to start" : "No cues in list"}
          </div>
        )}
      </div>

      {/* Control Bar - with bottom padding for mobile nav bar and safe area clearance (only on mobile) */}
      <div className="bg-gray-800 border-t border-gray-700 p-4 pb-[calc(5rem+env(safe-area-inset-bottom,0px))] md:pb-4">
        <div className="flex items-center justify-center space-x-4">
          {/* Scroll to live cue button */}
          <button
            onClick={scrollToLiveCue}
            disabled={currentCueIndex < 0}
            className="p-3 rounded-lg bg-gray-700 hover:bg-gray-600 disabled:opacity-50 disabled:cursor-not-allowed text-gray-300 transition-colors"
            title="Scroll to live cue"
          >
            <svg
              className="w-6 h-6"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"
              />
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"
              />
            </svg>
          </button>

          <button
            onClick={handlePrevious}
            disabled={currentCueIndex <= 0 || !canPlayback}
            className="p-3 rounded-lg bg-gray-700 hover:bg-gray-600 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            title={canPlayback ? "Previous (←)" : "Playback disabled in Watcher mode"}
          >
            <svg
              className="w-6 h-6"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M15 19l-7-7 7-7"
              />
            </svg>
          </button>

          <button
            onClick={handleGo}
            disabled={(isGoDisabled && !isPaused) || !canPlayback}
            className={`px-8 py-3 rounded-lg font-bold text-lg transition-colors text-white disabled:opacity-50 disabled:cursor-not-allowed ${
              isPaused
                ? "bg-amber-600 hover:bg-amber-700"
                : "bg-green-600 hover:bg-green-700"
            }`}
            title={!canPlayback ? "Playback disabled in Watcher mode" : isPaused ? "RESUME (Space/Enter)" : "GO (Space/Enter)"}
          >
            {isPaused ? "RESUME" : currentCueIndex === -1 ? "START" : "GO"}
          </button>

          {/* Next arrow button - provides familiar lighting console navigation alongside main GO button */}
          <button
            onClick={handleGo}
            disabled={isGoDisabled || !canPlayback}
            className="p-3 rounded-lg bg-gray-700 hover:bg-gray-600 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            title={canPlayback ? "Next (→)" : "Playback disabled in Watcher mode"}
          >
            <svg
              className="w-6 h-6"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M9 5l7 7-7 7"
              />
            </svg>
          </button>

          <button
            onClick={handleStop}
            disabled={!canPlayback}
            className="p-3 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            title={canPlayback ? "Stop (Esc)" : "Playback disabled in Watcher mode"}
          >
            <svg
              className="w-6 h-6"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
              />
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M9 10h6v4H9z"
              />
            </svg>
          </button>

          {/* Hurry Up button - completes current fade instantly */}
          <button
            onClick={handleHurryUp}
            disabled={!isFading || !canPlayback}
            className={`p-3 rounded-lg transition-colors ${
              isFading && canPlayback
                ? "bg-amber-600 hover:bg-amber-700 text-white"
                : "bg-gray-700 text-gray-500 cursor-not-allowed"
            }`}
            title={
              !canPlayback
                ? "Playback disabled in Watcher mode"
                : isFading
                  ? "Hurry Up - Complete fade instantly"
                  : "Hurry Up - Active during fade"
            }
            aria-label="Hurry up"
          >
            {/* Lightning bolt icon */}
            <svg
              className="w-6 h-6"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M13 10V3L4 14h7v7l9-11h-7z"
              />
            </svg>
          </button>
        </div>

        {/* Cue List Progress */}
        <div className="mt-4 flex items-center justify-center space-x-2">
          {cues.map((cue: Cue, index: number) => {
            const isCurrent = index === currentCueIndex;
            return (
              <button
                key={cue.id}
                onClick={() => {
                  if (isCurrent) {
                    scrollToLiveCue();
                  } else {
                    handleJumpToCue(index);
                  }
                }}
                className={`w-2 h-2 rounded-full transition-all ${
                  isCurrent && isPaused
                    ? "bg-amber-500 w-3 h-3"
                    : isCurrent
                      ? "bg-green-500 w-3 h-3"
                      : index < currentCueIndex
                        ? "bg-gray-600"
                        : "bg-gray-700 hover:bg-gray-600"
                }`}
                title={
                  isCurrent && isPaused
                    ? `${cue.cueNumber}: ${cue.name} (PAUSED - click to resume)`
                    : isCurrent
                      ? `${cue.cueNumber}: ${cue.name} (scroll to view)`
                      : `${cue.cueNumber}: ${cue.name}`
                }
              />
            );
          })}
        </div>

        <div className="mt-3 text-center text-xs text-gray-500">
          Space/Enter = {isPaused ? "RESUME" : "GO"} | ← → = Navigate | Esc =
          Stop
        </div>
        {isPaused && (
          <div className="mt-2 text-center text-sm text-amber-500 font-medium">
            ⚠ PAUSED — Click cue or press Space to resume
          </div>
        )}
      </div>

      {/* Add Cue Dialog */}
      <AddCueDialog
        isOpen={showAddCueDialog}
        onClose={() => {
          setShowAddCueDialog(false);
          setAddCueError(null);
        }}
        cueListId={cueList.id}
        currentCueNumber={
          currentCueIndex >= 0
            ? cues[currentCueIndex]?.cueNumber || currentCueIndex
            : -1
        }
        currentLookId={
          currentCueIndex >= 0 ? cues[currentCueIndex]?.look?.id || null : null
        }
        looks={looks}
        defaultFadeInTime={cueList.defaultFadeInTime || 3}
        defaultFadeOutTime={cueList.defaultFadeOutTime || 3}
        externalError={addCueError}
        onAdd={handleAddCue}
      />

      {/* Cue context menu, portaled to <body>: the cue list page root is
          `fixed inset-0 z-40`, which traps the menu's z-[9999] under
          MobileNav (z-50). Same pattern as ProjectManagementModal. */}
      {/* Context menu options: Edit operations require canEditContent permission */}
      {contextMenu &&
        createPortal(
          <ContextMenu
            x={contextMenu.x}
            y={contextMenu.y}
            options={[
              ...(canEditContent
                ? [
                    {
                      label: "Edit Cue",
                      onClick: handleEditCue,
                      icon: <PencilIcon className="w-4 h-4" />,
                    },
                    {
                      label: "Edit Look",
                      onClick: () => handleContextMenuEditLook(contextMenu.cue),
                      icon: (
                        <svg
                          className="w-4 h-4"
                          fill="none"
                          stroke="currentColor"
                          viewBox="0 0 24 24"
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth={2}
                            d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14"
                          />
                        </svg>
                      ),
                    },
                    {
                      label: "Duplicate Cue",
                      onClick: handleDuplicateCue,
                      icon: (
                        <svg
                          className="w-4 h-4"
                          fill="none"
                          stroke="currentColor"
                          viewBox="0 0 24 24"
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth={2}
                            d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"
                          />
                        </svg>
                      ),
                    },
                    {
                      label: "Add Cue",
                      onClick: handleAddCueFromContextMenu,
                      icon: (
                        <svg
                          className="w-4 h-4"
                          fill="none"
                          stroke="currentColor"
                          viewBox="0 0 24 24"
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth={2}
                            d="M12 4v16m8-8H4"
                          />
                        </svg>
                      ),
                    },
                    {
                      label: contextMenu.cue.skip ? "Unskip Cue" : "Skip Cue",
                      onClick: handleToggleCueSkip,
                      icon: contextMenu.cue.skip ? (
                        <svg
                          className="w-4 h-4"
                          fill="none"
                          stroke="currentColor"
                          viewBox="0 0 24 24"
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth={2}
                            d="M5 13l4 4L19 7"
                          />
                        </svg>
                      ) : (
                        <svg
                          className="w-4 h-4"
                          fill="none"
                          stroke="currentColor"
                          viewBox="0 0 24 24"
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth={2}
                            d="M13 5l7 7-7 7M5 5l7 7-7 7"
                          />
                        </svg>
                      ),
                    },
                    {
                      label: "Delete Cue",
                      onClick: handleContextMenuDeleteCue,
                      icon: (
                        <svg
                          className="w-4 h-4"
                          fill="none"
                          stroke="currentColor"
                          viewBox="0 0 24 24"
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth={2}
                            d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                          />
                        </svg>
                      ),
                      className:
                        "text-red-600 hover:text-red-800 dark:text-red-400 dark:hover:text-red-300",
                    },
                  ]
                : [
                    // In watcher mode, show a message that editing is disabled
                    {
                      label: "Editing disabled (Watcher mode)",
                      onClick: () => setContextMenu(null),
                      className: "text-gray-500 cursor-not-allowed",
                      disabled: true,
                    },
                  ]),
            ]}
            onDismiss={() => setContextMenu(null)}
          />,
          document.body,
        )}

      {/* Edit Cue Dialog */}
      {showEditCueDialog && editingCue && (
        <EditCueDialog
          isOpen={showEditCueDialog}
          onClose={() => {
            setShowEditCueDialog(false);
            setEditingCue(null);
            setEditCueError(null);
          }}
          cue={editingCue}
          looks={looks}
          availableEffects={availableEffects}
          externalError={editCueError}
          onUpdate={handleEditCueDialogUpdate}
          onAddEffect={handleAddEffectToCue}
          onRemoveEffect={handleRemoveEffectFromCue}
        />
      )}

      {/* Error Toast for mutation errors */}
      {mutationError && (
        <div className="fixed bottom-4 right-4 z-50 max-w-md">
          <div className="bg-red-600 text-white px-6 py-4 rounded-lg shadow-lg flex items-start">
            <svg
              className="w-6 h-6 mr-3 flex-shrink-0"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
              />
            </svg>
            <div className="flex-1">
              <h4 className="font-medium">Error</h4>
              <p className="text-sm mt-1">{mutationError}</p>
            </div>
            <button
              onClick={() => setMutationError(null)}
              className="ml-4 text-white hover:text-gray-200"
            >
              <svg
                className="w-5 h-5"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M6 18L18 6M6 6l12 12"
                />
              </svg>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
