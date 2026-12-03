'use client';

import { useState, useMemo, useCallback, useRef, useEffect } from 'react';
import { useQuery, useMutation, useApolloClient } from '@apollo/client';
import { useCurrentActiveLook } from '@/hooks/useCurrentActiveLook';
import { GET_LOOK, UPDATE_LOOK, START_PREVIEW_SESSION, CANCEL_PREVIEW_SESSION, UPDATE_PREVIEW_CHANNEL, INITIALIZE_PREVIEW_WITH_LOOK } from '@/graphql/looks';
import { GET_PROJECT_FIXTURES, REORDER_LOOK_FIXTURES } from '@/graphql/fixtures';
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  DragEndEvent,
} from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { InstanceChannel, FixtureInstance, FixtureValue } from '@/types';
import ColorPickerModal from './ColorPickerModal';
import UnsavedChangesModal from './UnsavedChangesModal';
import { channelValuesToRgb, applyIntensityToRgb, COLOR_CHANNEL_TYPES, createOptimizedColorMapping, InstanceChannelWithValue } from '@/utils/colorConversion';
import ChannelSlider from './ChannelSlider';
import { generateUUID } from '@/utils/uuid';
import { sparseToDense, denseToSparse } from '@/utils/channelConversion';
import { useUndoStack, UndoDelta, FixtureDelta, UndoAction } from '@/hooks/useUndoStack';
import {
  SaveMessage,
  STALE_FIXTURES_ERROR,
  STALE_FIXTURES_NOTICE,
  fetchProjectFixtureIds,
  findEditedFixtureIds,
  findFixturesDeletedElsewhere,
  findKeptFixtureIds,
  findRestoredValues,
  getSaveErrorMessage,
  isMissingFixtureError,
  splitByCurrentFixtures,
  withoutDeletedFixtures,
} from '@/utils/staleFixtures';
import { LookSaveMessage } from './LookEditorBottomActions';
import { SharedEditorState } from './LookEditorLayout';

interface ChannelListEditorProps {
  lookId: string;
  onClose?: () => void;
  /** Shared state from parent LookEditorLayout for coordinated editing */
  sharedState?: SharedEditorState;
  /** Callback when local dirty state changes (for name/description) */
  onDirtyChange?: (isDirty: boolean) => void;
  /** Fixture ID highlighted by hardware controller (Stream Deck dial navigation) */
  highlightedFixtureId?: string | null;
  /** Fixture ID to auto-expand (set when user presses dial to select a fixture) */
  autoExpandFixtureId?: string | null;
  /** Fixture ID currently selected for channel editing (via hardware controller) */
  selectedEditFixtureId?: string | null;
  /** Channel index highlighted by hardware controller (Stream Deck dial navigation) */
  highlightedChannelIndex?: number;
  /** Trigger to open color picker for selected fixture (incremented by Stream Deck COLOR key) */
  openColorPickerTrigger?: number;
}

// Extended FixtureValue interface with lookOrder for sorting
interface LookFixtureValue extends FixtureValue {
  lookOrder?: number;
}

/** One fixture as it is sent to the server */
interface SubmittedFixtureValue {
  fixtureId: string;
  channels: { offset: number; value: number }[];
}

interface ColorSwatchProps {
  channels: InstanceChannel[];
  getChannelValue: (channelIndex: number) => number;
  onColorClick: () => void;
}

/**
 * Converts a normalized color component (0-1) to a 2-digit uppercase hex string.
 * Exported for testing.
 *
 * @param n - Normalized color value between 0 and 1. Values outside this range
 *            are clamped to the nearest bound (0 or 1).
 * @returns Uppercase hex string (e.g., 'FF', '00', '82')
 */
export const toHex = (n: number): string => {
  const clamped = Math.min(1, Math.max(0, n));
  return Math.round(clamped * 255).toString(16).padStart(2, '0').toUpperCase();
};

/**
 * Displays a color swatch representing the current RGB values of fixture channels.
 * Converts channel values to hex color format (#RRGGBB) and shows a brightness
 * indicator glow effect when the color is active.
 *
 * @param props - Component props
 * @param props.channels - Array of fixture channels to extract color from
 * @param props.getChannelValue - Function to get current value (0-255) for a channel index
 * @param props.onColorClick - Callback when swatch is clicked to open color picker
 * @returns Color swatch component with hex color display, or null if no color channels
 */
function ColorSwatch({ channels, getChannelValue, onColorClick }: ColorSwatchProps) {
  const colorChannels = useMemo(() =>
    channels.filter(channel =>
      // Type assertion needed because COLOR_CHANNEL_TYPES is a readonly array of specific ChannelType values
      COLOR_CHANNEL_TYPES.includes(channel.type as typeof COLOR_CHANNEL_TYPES[number])
    ),
    [channels]
  );

  const color = useMemo(() => {
    if (colorChannels.length === 0) return null;

    // Build InstanceChannelWithValue array from current channel values
    const channelsWithValues: InstanceChannelWithValue[] = channels.map((channel, index) => ({
      ...channel,
      value: getChannelValue(index),
    }));

    // Delegate to shared utility for consistent color mixing (handles INDIGO-as-primary, etc.)
    const rgbWithIntensity = channelValuesToRgb(channelsWithValues);
    const { r, g, b } = applyIntensityToRgb(rgbWithIntensity);

    // applyIntensityToRgb returns 0-255; toHex expects 0-1, so divide back
    return `#${toHex(r / 255)}${toHex(g / 255)}${toHex(b / 255)}`;
  }, [colorChannels, channels, getChannelValue]);

  if (!color) return null;

  const brightness = colorChannels.some(channel => {
    const channelIndex = channels.indexOf(channel);
    return getChannelValue(channelIndex) > 0;
  });

  return (
    <div className="flex items-center space-x-2 px-2 py-1">
      <span className="text-xs text-gray-500 dark:text-gray-400">Color:</span>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          e.preventDefault();
          onColorClick();
        }}
        className="group relative focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-1 rounded-full"
        title="Click to open color picker"
      >
        <div
          className="w-6 h-6 rounded-full border-2 border-gray-300 dark:border-gray-600 shadow-sm group-hover:border-gray-400 dark:group-hover:border-gray-500 transition-colors cursor-pointer"
          style={{
            backgroundColor: color,
            boxShadow: brightness ? `0 0 8px ${color}` : undefined
          }}
        />
      </button>
      <span className="text-xs font-mono text-gray-500 dark:text-gray-400">{color}</span>
    </div>
  );
}

interface SortableFixtureRowProps {
  fixtureValue: LookFixtureValue;
  index: number;
  channelValues: Map<string, number[]>;
  formatFixtureInfo: (fixture: FixtureInstance) => string;
  handleChannelValueChange: (fixtureId: string, channelIndex: number, value: number) => void;
  handleColorSwatchClick: (fixtureId: string) => void;
  handleCopyFixture: (fixtureId: string) => void;
  handlePasteFixture: (fixtureId: string) => void;
  handleRemoveFixture: (fixtureId: string) => void;
  hasCopiedValues: boolean;
  isExpanded: boolean;
  onToggleExpand: () => void;
  isChannelActive: (fixtureId: string, channelIndex: number) => boolean;
  handleToggleChannelActive: (fixtureId: string, channelIndex: number, isActive: boolean) => void;
  /** Whether this fixture is highlighted by hardware controller navigation */
  isHighlighted?: boolean;
  /** Channel index highlighted by hardware controller (Stream Deck dial navigation) */
  highlightedChannelIndex?: number;
}

function SortableFixtureRow({
  fixtureValue,
  index: _index,
  channelValues,
  formatFixtureInfo,
  handleChannelValueChange,
  handleColorSwatchClick,
  handleCopyFixture,
  handlePasteFixture,
  handleRemoveFixture,
  hasCopiedValues,
  isChannelActive,
  handleToggleChannelActive,
  isExpanded,
  onToggleExpand,
  isHighlighted,
  highlightedChannelIndex,
}: SortableFixtureRowProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
  } = useSortable({ id: fixtureValue.fixture.id });

  const highlightRef = useRef<HTMLDivElement>(null);

  // Auto-scroll highlighted fixture into view
  useEffect(() => {
    if (isHighlighted && highlightRef.current) {
      highlightRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [isHighlighted]);

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  // Direct access to channels from the fixture
  const channels = fixtureValue.fixture.channels || [];
  const currentChannelValues = channelValues.get(fixtureValue.fixture.id) || sparseToDense(fixtureValue.channels || [], channels.length);

  // Helper function to get current channel value by index
  const getChannelValue = (channelIndex: number) => {
    return currentChannelValues[channelIndex] ?? 0;
  };

  return (
    <div
      ref={(node) => {
        setNodeRef(node);
        (highlightRef as React.MutableRefObject<HTMLDivElement | null>).current = node;
      }}
      style={style}
      className={`p-3 border-b border-gray-200 dark:border-gray-700 last:border-b-0 transition-colors duration-150${
        isHighlighted
          ? ' border-l-4 border-l-blue-500 bg-blue-50 dark:bg-blue-900/30'
          : ''
      }`}
      {...attributes}
    >
      <div className="flex items-start justify-between mb-2 px-2">
        <div className="flex items-center flex-1">
          <button
            type="button"
            className="mr-3 cursor-grab active:cursor-grabbing text-gray-400 hover:text-gray-600 dark:text-gray-500 dark:hover:text-gray-300"
            {...listeners}
            title="Drag to reorder"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 8h16M4 16h16" />
            </svg>
          </button>
          <div className="flex-1">
            <h4 className="text-sm font-medium text-gray-900 dark:text-white">
              {fixtureValue.fixture.name}
              <span className="ml-2 text-xs text-gray-500 dark:text-gray-400">
                {formatFixtureInfo(fixtureValue.fixture)}
              </span>
            </h4>
          </div>
        </div>
        <div className="flex items-center space-x-2">
          <button
            type="button"
            onClick={onToggleExpand}
            className="p-1 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
            title={isExpanded ? "Collapse channel sliders" : "Expand channel sliders"}
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              {isExpanded ? (
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 15l7-7 7 7" />
              ) : (
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
              )}
            </svg>
          </button>
          <ColorSwatch
            channels={channels}
            getChannelValue={getChannelValue}
            onColorClick={() => handleColorSwatchClick(fixtureValue.fixture.id)}
          />
          <button
            type="button"
            onClick={() => handleCopyFixture(fixtureValue.fixture.id)}
            className="p-1 text-gray-500 hover:text-blue-600 dark:text-gray-400 dark:hover:text-blue-400 transition-colors"
            title="Copy channel values"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
            </svg>
          </button>
          {hasCopiedValues && (
            <button
              type="button"
              onClick={() => handlePasteFixture(fixtureValue.fixture.id)}
              className="p-1 text-gray-500 hover:text-green-600 dark:text-gray-400 dark:hover:text-green-400 transition-colors"
              title="Paste channel values"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
              </svg>
            </button>
          )}
          <button
            type="button"
            onClick={() => handleRemoveFixture(fixtureValue.fixture.id)}
            className="p-1 text-red-500 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300"
            title="Remove from look"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      </div>

      {/* Compact view: show channel values as a list of numbers */}
      {!isExpanded && (
        <div className="px-2 py-2 bg-gray-50 dark:bg-gray-700/30 rounded">
          <div className="text-xs font-mono space-x-2">
            <span className="text-gray-500 dark:text-gray-400">Values:</span>
            {channels.map((_channel: InstanceChannel, channelIndex: number) => {
              const isActive = isChannelActive(fixtureValue.fixture.id, channelIndex);
              const value = getChannelValue(channelIndex);
              return (
                <span
                  key={channelIndex}
                  className={`inline-block ${isActive ? 'text-gray-900 dark:text-gray-100' : 'text-gray-400 dark:text-gray-500'}`}
                  title={isActive ? undefined : 'Inactive channel (not saved)'}
                >
                  {isActive ? value : `(${value})`}
                  {channelIndex < channels.length - 1 && ','}
                </span>
              );
            })}
          </div>
        </div>
      )}

      {/* Expanded view: show full channel sliders */}
      {isExpanded && (
        <div className="space-y-0">
          {channels.map((channel: InstanceChannel, channelIndex: number) => (
            <ChannelSlider
              key={`${fixtureValue.id}-${channel.id}-${channelIndex}`}
              channel={channel}
              value={getChannelValue(channelIndex)}
              onChange={(value) => handleChannelValueChange(fixtureValue.fixture.id, channelIndex, value)}
              isActive={isChannelActive(fixtureValue.fixture.id, channelIndex)}
              onToggleActive={(active) => handleToggleChannelActive(fixtureValue.fixture.id, channelIndex, active)}
              isHighlighted={highlightedChannelIndex === channelIndex}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export default function ChannelListEditor({ lookId, onClose, sharedState, onDirtyChange: _onDirtyChange, highlightedFixtureId, autoExpandFixtureId, selectedEditFixtureId, highlightedChannelIndex, openColorPickerTrigger }: ChannelListEditorProps) {
  // Determine if we're using shared state from parent
  const useSharedState = !!sharedState;

  // Local state for channel values (only used when not using shared state)
  const [localChannelValues, setLocalChannelValues] = useState<Map<string, number[]>>(new Map());

  // Use shared state's channel values if provided, otherwise use local state
  const channelValues = useSharedState ? sharedState.channelValues : localChannelValues;
  const setChannelValues = useSharedState
    ? (_fn: (prev: Map<string, number[]>) => Map<string, number[]>) => {
        // When using shared state, changes should go through onChannelValueChange callback
        // This setter should never be called; throw an error to catch unintended usage
        throw new Error('setChannelValues should not be called when using shared state. Use onChannelValueChange instead.');
      }
    : setLocalChannelValues;

  const [lookName, setLookName] = useState('');
  const [lookDescription, setLookDescription] = useState('');
  // Sort and reorder errors; the result of a save is in saveMessage
  const [error, setError] = useState<string | null>(null);

  const client = useApolloClient();

  // True while a save runs, including the check before it. The ref stops a
  // second submit that comes before the button is disabled or skips the button.
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  // Result of the last save. With shared state the parent holds it, so there is only one.
  const [localSaveMessage, setLocalSaveMessage] = useState<SaveMessage | null>(null);
  const saveMessage = sharedState ? sharedState.saveMessage : localSaveMessage;
  const setSaveMessage = sharedState ? sharedState.onSaveMessageChange : setLocalSaveMessage;
  const saveMessageRef = useRef<HTMLDivElement>(null);

  // Fixtures that a recovery removed. A look reply that was sent before the
  // deletion can still arrive late, and must not bring them back.
  const [localDeletedFixtureIds, setLocalDeletedFixtureIds] = useState<ReadonlySet<string>>(new Set());
  const deletedFixtureIds = sharedState ? sharedState.deletedFixtureIds : localDeletedFixtureIds;

  // The list may be scrolled when a save ends (a Stream Dock can save too)
  useEffect(() => {
    if (saveMessage) {
      saveMessageRef.current?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [saveMessage]);

  // Preview mode state
  const [previewMode, setPreviewMode] = useState(false);
  const [previewSessionId, setPreviewSessionId] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);

  // Color picker state
  const [colorPickerOpen, setColorPickerOpen] = useState(false);
  const [selectedFixtureId, setSelectedFixtureId] = useState<string | null>(null);
  const [tempColor, setTempColor] = useState({ r: 255, g: 255, b: 255 });
  const [tempIntensity, setTempIntensity] = useState(1); // Intensity value (0-1)

  // Fixture management state
  const [showAddFixtures, setShowAddFixtures] = useState(false);
  const [selectedFixturesToAdd, setSelectedFixturesToAdd] = useState<Set<string>>(new Set());
  const [localRemovedFixtures, setLocalRemovedFixtures] = useState<Set<string>>(new Set());
  const [showSortDropdown, setShowSortDropdown] = useState(false);

  // Use shared state's removed fixtures if provided, otherwise use local state
  const removedFixtures = useSharedState ? sharedState.removedFixtureIds : localRemovedFixtures;
  const [lastClickedFixtureIndex, setLastClickedFixtureIndex] = useState<number | null>(null);

  // Expand/collapse state for fixtures - track which fixtures are expanded
  const [expandedFixtures, setExpandedFixtures] = useState<Set<string>>(new Set());

  // Auto-expand fixture when selected via hardware controller (dial press)
  useEffect(() => {
    if (autoExpandFixtureId) {
      setExpandedFixtures(prev => {
        if (prev.has(autoExpandFixtureId)) return prev;
        const next = new Set(prev);
        next.add(autoExpandFixtureId);
        return next;
      });
    }
  }, [autoExpandFixtureId]);

  // Open color picker when triggered by hardware controller (Stream Deck COLOR key)
  // Use a ref for handleColorSwatchClick since it's defined later in the component
  const colorSwatchClickRef = useRef<((fixtureId: string) => void) | null>(null);
  const prevColorPickerTrigger = useRef(openColorPickerTrigger ?? 0);
  useEffect(() => {
    if (openColorPickerTrigger !== undefined && openColorPickerTrigger > prevColorPickerTrigger.current) {
      prevColorPickerTrigger.current = openColorPickerTrigger;
      // Open color picker for the currently selected fixture
      if (selectedEditFixtureId && colorSwatchClickRef.current) {
        colorSwatchClickRef.current(selectedEditFixtureId);
      }
    }
  }, [openColorPickerTrigger, selectedEditFixtureId]);

  // Copy/paste state
  const [copiedChannelValues, setCopiedChannelValues] = useState<number[] | null>(null);
  const [copiedActiveChannels, setCopiedActiveChannels] = useState<Set<number> | null>(null);
  const [showCopiedFeedback, setShowCopiedFeedback] = useState(false);
  const copyFeedbackTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  // Form ref for programmatic submission
  const formRef = useRef<HTMLFormElement>(null);

  // Track which channels are active (will be saved) per fixture (local state when not using shared)
  const [localActiveChannels, setLocalActiveChannels] = useState<Map<string, Set<number>>>(new Map());

  // Use shared state's active channels if provided, otherwise use local state
  const activeChannels = useSharedState ? sharedState.activeChannels : localActiveChannels;
  // Note: setActiveChannels is not used directly anymore - we use handleToggleChannelActive instead
  // This is kept for type compatibility but the actual toggling goes through the handler

  // Initial state for dirty tracking (set from server data)
  const [initialChannelValues, setInitialChannelValues] = useState<Map<string, number[]>>(new Map());
  const [initialLookName, setInitialLookName] = useState('');
  const [initialLookDescription, setInitialLookDescription] = useState('');

  // Local undo/redo stack (only used when not using shared state)
  const localUndoStack = useUndoStack({
    maxStackSize: 50,
    coalesceWindowMs: 500,
  });

  // Use shared undo/redo if provided
  const canUndo = useSharedState ? sharedState.canUndo : localUndoStack.canUndo;
  const canRedo = useSharedState ? sharedState.canRedo : localUndoStack.canRedo;
  // Memoize clearHistory to avoid changing identity on every render
  const clearHistory = useMemo(
    () => (useSharedState ? () => {} : localUndoStack.clearHistory),
    [useSharedState, localUndoStack.clearHistory]
  );

  // Unsaved changes modal state
  const [showUnsavedModal, setShowUnsavedModal] = useState(false);

  // Helper function to format fixture information display
  const formatFixtureInfo = (fixture: FixtureInstance): string => {
    const parts = [
      `${fixture.manufacturer} ${fixture.model}`,
      `U${fixture.universe}:${fixture.startChannel}`
    ];

    if (fixture.modeName) {
      parts.push(fixture.modeName);
    }

    return parts.join(' • ');
  };

  const { data: lookData, loading, refetch: refetchLook } = useQuery(GET_LOOK, {
    variables: { id: lookId },
    skip: !lookId, // Always fetch look data for fixture list and name/description
    onCompleted: (data) => {
      if (data.look) {
        // Initialize look name and description
        setLookName(data.look.name);
        setLookDescription(data.look.description || '');

        // Store initial values for dirty tracking
        setInitialLookName(data.look.name);
        setInitialLookDescription(data.look.description || '');

        // Only initialize channel values when NOT using shared state
        // When using shared state, the parent (LookEditorLayout) manages these
        if (!useSharedState) {
          // Initialize channel values map with fixture arrays
          // Convert sparse format to dense for internal state
          const values = new Map<string, number[]>();
          // Track which channels are active (present in the sparse array)
          const active = new Map<string, Set<number>>();
          data.look.fixtureValues.forEach((fixtureValue: LookFixtureValue) => {
            const channelCount = fixtureValue.fixture.channels?.length || 0;
            const denseValues = sparseToDense(fixtureValue.channels || [], channelCount);
            values.set(fixtureValue.fixture.id, denseValues);

            // Build set of active channel indices from sparse array
            const activeSet = new Set<number>();
            (fixtureValue.channels || []).forEach((ch: { offset: number }) => {
              activeSet.add(ch.offset);
            });
            active.set(fixtureValue.fixture.id, activeSet);
          });
          setLocalChannelValues(values);
          setLocalActiveChannels(active);

          // Store initial values for dirty tracking
          setInitialChannelValues(new Map(values.entries()));

          // Clear undo history on fresh load
          localUndoStack.clearHistory();
        }

        // Reset fixture management state (local state only - shared state is managed by parent)
        setLocalRemovedFixtures(new Set());
        setSelectedFixturesToAdd(new Set());
      }
    },
  });

  const look = useMemo(
    () => withoutDeletedFixtures(lookData?.look, deletedFixtureIds),
    [lookData?.look, deletedFixtureIds]
  );

  // Fixtures to add to the look: the selected ones, and those that left the look
  // but whose edits a recovery kept. The parent holds those edits, so they also
  // survive when this list is closed and opened again.
  const keptEditedFixtureIds = sharedState?.keptEditedFixtureIds;
  const pendingAddIds = useMemo(() => {
    if (!keptEditedFixtureIds?.size) return selectedFixturesToAdd;
    const lookIds = new Set(look?.fixtureValues.map((fv: LookFixtureValue) => fv.fixture.id));
    const keptIds = Array.from(keptEditedFixtureIds).filter(
      id => !lookIds.has(id) && channelValues.has(id)
    );
    return new Set([...selectedFixturesToAdd, ...keptIds]);
  }, [keptEditedFixtureIds, selectedFixturesToAdd, look, channelValues]);

  // Compute local dirty state (name/description changes, fixture add/remove)
  const localDirtyState = useMemo(() => {
    // Check if name or description changed
    if (lookName !== initialLookName) return true;
    if (lookDescription !== initialLookDescription) return true;

    // Check if any fixtures were added or removed
    if (pendingAddIds.size > 0 || removedFixtures.size > 0) return true;

    return false;
  }, [lookName, lookDescription, initialLookName, initialLookDescription, pendingAddIds, removedFixtures]);

  // Combined dirty state - when using shared state, combine local dirty with parent's isDirty
  const isDirty = useMemo(() => {
    if (useSharedState && sharedState) {
      // Dirty if either parent has unsaved channel changes or local has name/description changes
      return sharedState.isDirty || localDirtyState;
    }

    // Local-only mode: check everything
    if (localDirtyState) return true;

    // Check if channel values changed
    for (const [fixtureId, currentValues] of channelValues) {
      const initialValues = initialChannelValues.get(fixtureId);
      if (!initialValues) return true; // New fixture
      if (currentValues.length !== initialValues.length) return true;
      for (let i = 0; i < currentValues.length; i++) {
        if (currentValues[i] !== initialValues[i]) return true;
      }
    }

    return false;
  }, [useSharedState, sharedState, localDirtyState, channelValues, initialChannelValues]);

  // Clear selectedFixturesToAdd when those fixtures appear in look.fixtureValues (after save)
  // Clear localRemovedFixtures when those fixtures no longer exist in look.fixtureValues (after save)
  // This fixes the dirty flag not resetting after save since onCompleted only fires on initial load
  useEffect(() => {
    if (!look?.fixtureValues) return;

    // Track if effect is still current to avoid state updates after unmount
    let isCurrent = true;

    const serverFixtureIds = new Set(
      look.fixtureValues.map((fv: LookFixtureValue) => fv.fixture.id)
    );

    // Check if any fixtures we were adding are now in the server data
    if (selectedFixturesToAdd.size > 0) {
      const fixturesNowSaved = Array.from(selectedFixturesToAdd).filter(id =>
        serverFixtureIds.has(id)
      );

      // If any fixtures were saved, clear them from selectedFixturesToAdd
      if (fixturesNowSaved.length > 0 && isCurrent) {
        setSelectedFixturesToAdd(prev => {
          const newSet = new Set(prev);
          fixturesNowSaved.forEach(id => newSet.delete(id));
          return newSet;
        });
      }
    }

    // Check if any fixtures we marked as removed are now gone from server data
    // Only handle local removed fixtures (shared state is managed by parent)
    if (!useSharedState && localRemovedFixtures.size > 0) {
      const fixturesNowRemoved = Array.from(localRemovedFixtures).filter(id =>
        !serverFixtureIds.has(id)
      );

      // If any removed fixtures are now gone from server, clear them from localRemovedFixtures
      if (fixturesNowRemoved.length > 0 && isCurrent) {
        setLocalRemovedFixtures(prev => {
          const newSet = new Set(prev);
          fixturesNowRemoved.forEach(id => newSet.delete(id));
          return newSet;
        });
      }
    }

    return () => {
      isCurrent = false;
    };
  }, [look?.fixtureValues, selectedFixturesToAdd, useSharedState, localRemovedFixtures]);

  // Get all project fixtures to show available fixtures for adding
  const { data: projectFixturesData } = useQuery(GET_PROJECT_FIXTURES, {
    variables: { projectId: look?.project?.id },
    skip: !look?.project?.id,
  });

  // Forget pending adds of fixtures that were deleted elsewhere
  const projectFixtures: FixtureInstance[] | undefined = projectFixturesData?.project?.fixtures;
  useEffect(() => {
    // Not loaded yet: nothing is known to be deleted
    if (!projectFixtures) return;

    const projectFixtureIds = new Set(projectFixtures.map((fixture) => fixture.id));
    setSelectedFixturesToAdd(prev => {
      const existing = Array.from(prev).filter(id => projectFixtureIds.has(id));
      return existing.length === prev.size ? prev : new Set(existing);
    });
  }, [projectFixtures, selectedFixturesToAdd]);

  // Subscribe to current active look updates to check if this look is currently being played
  const { currentActiveLook } = useCurrentActiveLook();

  // Check if the look being edited is currently active
  const isLookCurrentlyActive = currentActiveLook?.id === lookId;

  const [updateLook, { loading: updating }] = useMutation(UPDATE_LOOK, {
    onCompleted: () => {
      // Refetch to get latest data
      refetchLook();
      // When using shared state, don't close after saving - just save and stay in editor
      // This prevents the confusing behavior of showing the unsaved changes modal
      // User can manually switch views or close when ready
      if (!useSharedState && onClose) {
        handleClose();
      }
    },
    // No onError: with it Apollo would hide the error from handleSubmit
  });

  const saveInProgress = updating || saving;

  const [startPreviewSession] = useMutation(START_PREVIEW_SESSION, {
    onCompleted: (data) => {
      setPreviewSessionId(data.startPreviewSession.id);
      setPreviewMode(true);
      setPreviewError(null);
    },
    onError: (error) => {

      setPreviewError(error.message);
      setPreviewMode(false);
    },
  });

  const [cancelPreviewSession] = useMutation(CANCEL_PREVIEW_SESSION, {
    onCompleted: () => {
      setPreviewSessionId(null);
      setPreviewMode(false);
      setPreviewError(null);
    },
    onError: (error) => {

      setPreviewError(error.message);
    },
  });

  const [updatePreviewChannel] = useMutation(UPDATE_PREVIEW_CHANNEL, {
    onError: (_error) => {

      // Don't show error for individual channel updates as they happen frequently
    },
  });

  const [initializePreviewWithLook] = useMutation(INITIALIZE_PREVIEW_WITH_LOOK, {
    onError: (error) => {

      setPreviewError(error.message);
    },
  });

  const [reorderLookFixtures] = useMutation(REORDER_LOOK_FIXTURES, {
    onError: (error) => {

      setError(`Failed to reorder fixtures: ${error.message}`);
    },
  });

  // Drag and drop sensors
  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  // Ref to store timeout ID for debouncing
  const debounceTimeoutRef = useRef<NodeJS.Timeout>();

  // Debounced preview update function
  const debouncedPreviewUpdate = useCallback((fixtureId: string, channelIndex: number, value: number) => {
    if (!previewMode || !previewSessionId) return;

    // Clear the previous timeout
    if (debounceTimeoutRef.current) {
      clearTimeout(debounceTimeoutRef.current);
    }

    // Set a new timeout
    debounceTimeoutRef.current = setTimeout(() => {
      updatePreviewChannel({
        variables: {
          sessionId: previewSessionId,
          fixtureId,
          channelIndex,
          value,
        },
      });
    }, 50); // 50ms debounce for smooth real-time updates
  }, [previewMode, previewSessionId, updatePreviewChannel]);

  const handleChannelValueChange = useCallback((fixtureId: string, channelIndex: number, value: number) => {
    // If using shared state, delegate to parent's handler
    if (useSharedState && sharedState) {
      sharedState.onChannelValueChange(fixtureId, channelIndex, value);
      return;
    }

    // Local state management (when not using shared state)
    // Capture previous value for undo
    const previousValue = channelValues.get(fixtureId)?.[channelIndex] ?? 0;

    setLocalChannelValues(prev => {
      const newValues = new Map(prev);
      const fixtureValues = [...(newValues.get(fixtureId) || [])];
      fixtureValues[channelIndex] = value;
      newValues.set(fixtureId, fixtureValues);
      return newValues;
    });

    // Push to undo stack
    const undoDelta: UndoDelta = {
      fixtureId,
      channelIndex,
      previousValue,
      newValue: value,
    };
    localUndoStack.pushAction({
      type: 'CHANNEL_CHANGE',
      channelDeltas: [undoDelta],
      description: `Changed channel ${channelIndex}`,
    });

    // Send real-time update if preview mode is active
    if (previewMode && previewSessionId) {
      debouncedPreviewUpdate(fixtureId, channelIndex, value);
    }
  }, [useSharedState, sharedState, channelValues, previewMode, previewSessionId, debouncedPreviewUpdate, localUndoStack]);

  // Color picker handlers
  // Keep ref updated for hardware controller trigger (defined before this function)
  const handleColorSwatchClick = (fixtureId: string) => {
    // Look for the fixture in activeFixtureValues (includes both saved and newly added fixtures)
    const fixtureValue = activeFixtureValues.find((fv: LookFixtureValue) => fv.fixture.id === fixtureId);
    if (!fixtureValue) return;

    const channels = (fixtureValue.fixture.channels || []).map((channelDef: InstanceChannel, index: number) => ({
      ...channelDef,
      value: channelValues.get(fixtureId)?.[index] ?? 0,
    }));

    // Get UNSCALED color and intensity from channels
    // This ensures the color picker works correctly with fixtures that have INTENSITY channels
    const { r, g, b, intensity: currentIntensity } = channelValuesToRgb(channels);
    const currentColor = { r, g, b };

    setSelectedFixtureId(fixtureId);
    setTempColor(currentColor);
    setTempIntensity(currentIntensity);
    setColorPickerOpen(true);
  };
  // Keep ref in sync for the hardware controller trigger useEffect above
  colorSwatchClickRef.current = handleColorSwatchClick;

  const handleColorChange = (color: { r: number; g: number; b: number }) => {
    setTempColor(color);

    // Apply color in real-time for preview
    if (selectedFixtureId) {
      applyColorToFixture(selectedFixtureId, color, false);
    }
  };

  const handleColorSelect = (color: { r: number; g: number; b: number }) => {
    if (selectedFixtureId) {
      applyColorToFixture(selectedFixtureId, color, true);
    }
  };

  const handleIntensityChange = (intensity: number) => {
    setTempIntensity(intensity);

    // Re-apply current color with new intensity for real-time preview
    if (selectedFixtureId) {
      applyColorToFixture(selectedFixtureId, tempColor, false, intensity);
    }
  };

  // Check if a specific channel is active (will be saved to the look)
  const isChannelActive = useCallback((fixtureId: string, channelIndex: number): boolean => {
    const fixtureActiveChannels = activeChannels.get(fixtureId);
    // If no active channels tracked for this fixture, default to all active
    if (!fixtureActiveChannels) return true;
    return fixtureActiveChannels.has(channelIndex);
  }, [activeChannels]);

  // Toggle a channel's active state
  const handleToggleChannelActive = useCallback((fixtureId: string, channelIndex: number, isActive: boolean) => {
    // If using shared state, delegate to parent's handler
    if (useSharedState && sharedState) {
      sharedState.onToggleChannelActive(fixtureId, channelIndex, isActive);
      return;
    }

    // Local state management
    setLocalActiveChannels(prev => {
      const newMap = new Map(prev);
      const fixtureSet = new Set(newMap.get(fixtureId) || []);
      if (isActive) {
        fixtureSet.add(channelIndex);
      } else {
        fixtureSet.delete(channelIndex);
      }
      newMap.set(fixtureId, fixtureSet);
      return newMap;
    });
  }, [useSharedState, sharedState]);

  // Helper to apply undo action (handles all action types)
  const applyUndoAction = useCallback((action: UndoAction) => {
    // Handle fixture add - undo by removing fixtures
    if (action.type === 'FIXTURE_ADD' && action.fixtureDeltas) {
      action.fixtureDeltas.forEach(delta => {
        // Remove from selectedFixturesToAdd
        setSelectedFixturesToAdd(prev => {
          const newSet = new Set(prev);
          newSet.delete(delta.fixtureId);
          return newSet;
        });
        // Remove channel values from parent's localFixtureValues
        if (useSharedState && sharedState) {
          sharedState.onDeleteFixtureValues(delta.fixtureId);
        } else {
          setLocalChannelValues(prev => {
            const newMap = new Map(prev);
            newMap.delete(delta.fixtureId);
            return newMap;
          });
        }
      });
      return;
    }

    // Handle fixture remove - undo by restoring fixtures
    if (action.type === 'FIXTURE_REMOVE' && action.fixtureDeltas) {
      action.fixtureDeltas.forEach(delta => {
        if (delta.wasNewFixture) {
          // Was a newly added fixture, restore to selectedFixturesToAdd
          setSelectedFixturesToAdd(prev => new Set([...prev, delta.fixtureId]));
        } else {
          // Was an existing fixture, remove from removedFixtures
          if (useSharedState && sharedState) {
            sharedState.onUnremoveFixture(delta.fixtureId);
          } else {
            setLocalRemovedFixtures(prev => {
              const newSet = new Set(prev);
              newSet.delete(delta.fixtureId);
              return newSet;
            });
          }
        }
        // Restore channel values if available
        if (delta.channelValues) {
          if (useSharedState && sharedState) {
            // Use no-undo version to avoid creating new undo actions during undo
            delta.channelValues.forEach((value, index) => {
              sharedState.onChannelValueChangeNoUndo(delta.fixtureId, index, value);
            });
          } else {
            setLocalChannelValues(prev => {
              const newMap = new Map(prev);
              newMap.set(delta.fixtureId, delta.channelValues!);
              return newMap;
            });
          }
        }
      });
      return;
    }

    // Handle channel deltas
    if (action.channelDeltas) {
      if (useSharedState && sharedState) {
        // In shared state mode, update through parent's callbacks
        // Use the no-undo version to avoid creating new undo actions during undo
        action.channelDeltas.forEach(delta => {
          sharedState.onChannelValueChangeNoUndo(delta.fixtureId, delta.channelIndex, delta.previousValue);
          // Also update preview if active
          if (previewMode && previewSessionId) {
            updatePreviewChannel({
              variables: {
                sessionId: previewSessionId,
                fixtureId: delta.fixtureId,
                channelIndex: delta.channelIndex,
                value: delta.previousValue,
              },
            });
          }
        });
      } else {
        setLocalChannelValues(prev => {
          const newValues = new Map(prev);
          action.channelDeltas!.forEach(delta => {
            const fixtureValues = [...(newValues.get(delta.fixtureId) || [])];
            fixtureValues[delta.channelIndex] = delta.previousValue;
            newValues.set(delta.fixtureId, fixtureValues);

            // Also update preview if active
            if (previewMode && previewSessionId) {
              updatePreviewChannel({
                variables: {
                  sessionId: previewSessionId,
                  fixtureId: delta.fixtureId,
                  channelIndex: delta.channelIndex,
                  value: delta.previousValue,
                },
              });
            }
          });
          return newValues;
        });
      }
    }
  }, [useSharedState, sharedState, previewMode, previewSessionId, updatePreviewChannel]);

  // Handle undo with timestamp-based ordering when using shared state
  const handleUndo = useCallback(() => {
    if (useSharedState && sharedState) {
      // In shared state mode, compare timestamps between local and parent stacks
      const localPeek = localUndoStack.peekUndo();
      const parentPeek = sharedState.peekUndoAction();

      // Determine which action is more recent
      let action: UndoAction | null = null;
      if (localPeek && parentPeek) {
        // Both stacks have actions - use the more recent one
        if (localPeek.timestamp >= parentPeek.timestamp) {
          action = localUndoStack.undo();
        } else {
          action = sharedState.rawUndo();
        }
      } else if (localPeek) {
        // Only local stack has actions
        action = localUndoStack.undo();
      } else if (parentPeek) {
        // Only parent stack has actions
        action = sharedState.rawUndo();
      }

      if (action) {
        applyUndoAction(action);
      }
    } else {
      // Local mode - only use local stack
      const action = localUndoStack.canUndo ? localUndoStack.undo() : null;
      if (action) {
        applyUndoAction(action);
      }
    }
  }, [useSharedState, sharedState, localUndoStack, applyUndoAction]);

  // Helper to apply redo action (handles all action types)
  const applyRedoAction = useCallback((action: UndoAction) => {
    // Handle fixture add - redo by re-adding fixtures
    if (action.type === 'FIXTURE_ADD' && action.fixtureDeltas) {
      action.fixtureDeltas.forEach(delta => {
        // Re-add to selectedFixturesToAdd
        setSelectedFixturesToAdd(prev => new Set([...prev, delta.fixtureId]));
        // Restore channel values
        if (delta.channelValues) {
          if (useSharedState && sharedState) {
            // Use no-undo version to avoid creating new undo actions during redo
            delta.channelValues.forEach((value, index) => {
              sharedState.onChannelValueChangeNoUndo(delta.fixtureId, index, value);
            });
          } else {
            setLocalChannelValues(prev => {
              const newMap = new Map(prev);
              newMap.set(delta.fixtureId, delta.channelValues!);
              return newMap;
            });
          }
        }
      });
      return;
    }

    // Handle fixture remove - redo by re-removing fixtures
    if (action.type === 'FIXTURE_REMOVE' && action.fixtureDeltas) {
      action.fixtureDeltas.forEach(delta => {
        if (delta.wasNewFixture) {
          // Was a newly added fixture, remove from selectedFixturesToAdd
          setSelectedFixturesToAdd(prev => {
            const newSet = new Set(prev);
            newSet.delete(delta.fixtureId);
            return newSet;
          });
        } else {
          // Was an existing fixture, add back to removedFixtures
          if (useSharedState && sharedState) {
            sharedState.onRemoveFixture(delta.fixtureId);
          } else {
            setLocalRemovedFixtures(prev => new Set([...prev, delta.fixtureId]));
          }
        }
      });
      return;
    }

    // Handle channel deltas
    if (action.channelDeltas) {
      if (useSharedState && sharedState) {
        // In shared state mode, update through parent's callbacks
        // Use the no-undo version to avoid creating new undo actions during redo
        action.channelDeltas.forEach(delta => {
          sharedState.onChannelValueChangeNoUndo(delta.fixtureId, delta.channelIndex, delta.newValue);
          // Also update preview if active
          if (previewMode && previewSessionId) {
            updatePreviewChannel({
              variables: {
                sessionId: previewSessionId,
                fixtureId: delta.fixtureId,
                channelIndex: delta.channelIndex,
                value: delta.newValue,
              },
            });
          }
        });
      } else {
        setLocalChannelValues(prev => {
          const newValues = new Map(prev);
          action.channelDeltas!.forEach(delta => {
            const fixtureValues = [...(newValues.get(delta.fixtureId) || [])];
            fixtureValues[delta.channelIndex] = delta.newValue;
            newValues.set(delta.fixtureId, fixtureValues);

            // Also update preview if active
            if (previewMode && previewSessionId) {
              updatePreviewChannel({
                variables: {
                  sessionId: previewSessionId,
                  fixtureId: delta.fixtureId,
                  channelIndex: delta.channelIndex,
                  value: delta.newValue,
                },
              });
            }
          });
          return newValues;
        });
      }
    }
  }, [useSharedState, sharedState, previewMode, previewSessionId, updatePreviewChannel]);

  // Handle redo with timestamp-based ordering when using shared state
  const handleRedo = useCallback(() => {
    if (useSharedState && sharedState) {
      // In shared state mode, compare timestamps between local and parent stacks
      const localPeek = localUndoStack.peekRedo();
      const parentPeek = sharedState.peekRedoAction();

      // Determine which action is more recent (for redo, we want the OLDER action first)
      // Use strict < to ensure deterministic behavior when timestamps are equal
      let action: UndoAction | null = null;
      if (localPeek && parentPeek) {
        // Both stacks have actions - use the older one (redo in chronological order)
        if (localPeek.timestamp < parentPeek.timestamp) {
          action = localUndoStack.redo();
        } else {
          action = sharedState.rawRedo();
        }
      } else if (localPeek) {
        // Only local stack has actions
        action = localUndoStack.redo();
      } else if (parentPeek) {
        // Only parent stack has actions
        action = sharedState.rawRedo();
      }

      if (action) {
        applyRedoAction(action);
      }
    } else {
      // Local mode - only use local stack
      const action = localUndoStack.canRedo ? localUndoStack.redo() : null;
      if (action) {
        applyRedoAction(action);
      }
    }
  }, [useSharedState, sharedState, localUndoStack, applyRedoAction]);

  const applyColorToFixture = (fixtureId: string, color: { r: number; g: number; b: number }, _final: boolean, intensityOverride?: number) => {
    // Look for the fixture in activeFixtureValues (includes both saved and newly added fixtures)
    const fixtureValue = activeFixtureValues.find((fv: LookFixtureValue) => fv.fixture.id === fixtureId);
    if (!fixtureValue) return;

    const channels = (fixtureValue.fixture.channels || []).map((channelDef: InstanceChannel, index: number) => ({
      ...channelDef,
      value: channelValues.get(fixtureId)?.[index] ?? 0,
    }));

    // Use intelligent color mapping with intensity support
    // Use intensityOverride if provided (for real-time preview), otherwise use tempIntensity state
    const effectiveIntensity = intensityOverride !== undefined ? intensityOverride : tempIntensity;
    const newChannelValues = createOptimizedColorMapping(color, channels, effectiveIntensity);

    // Collect all channel updates
    const channelUpdates: { channelIndex: number; value: number }[] = [];

    Object.entries(newChannelValues).forEach(([channelId, value]) => {
      const channelIndex = channels.findIndex((ch: InstanceChannel) => ch.id === channelId);
      if (channelIndex !== -1) {
        channelUpdates.push({ channelIndex, value });
      }
    });

    // Apply all channel changes to state
    if (useSharedState && sharedState) {
      // When using shared state, use the batch handler to avoid multiple re-renders and undo entries
      const changes = channelUpdates.map(({ channelIndex, value }) => ({
        fixtureId,
        channelIndex,
        value,
      }));
      sharedState.onBatchChannelValueChange(changes);
    } else {
      // Using local state
      setChannelValues(prev => {
        const newValues = new Map(prev);
        const fixtureValues = [...(newValues.get(fixtureId) || [])];
        channelUpdates.forEach(({ channelIndex, value }) => {
          fixtureValues[channelIndex] = value;
        });
        newValues.set(fixtureId, fixtureValues);
        return newValues;
      });
    }

    // Send preview updates for all changed channels if in preview mode
    if (previewMode && previewSessionId) {
      // Send each channel update immediately without debouncing for color changes
      channelUpdates.forEach(({ channelIndex, value }) => {
        updatePreviewChannel({
          variables: {
            sessionId: previewSessionId,
            fixtureId,
            channelIndex,
            value,
          },
        });
      });
    }
  };

  // Copy/paste handlers
  const handleCopyFixture = useCallback((fixtureId: string) => {
    const values = channelValues.get(fixtureId);
    if (values) {
      setCopiedChannelValues([...values]);
      // Also copy active channels state
      const fixtureActiveChannels = activeChannels.get(fixtureId);
      setCopiedActiveChannels(fixtureActiveChannels ? new Set(fixtureActiveChannels) : null);

      // Show visual feedback
      setShowCopiedFeedback(true);
      if (copyFeedbackTimeoutRef.current) {
        clearTimeout(copyFeedbackTimeoutRef.current);
      }
      copyFeedbackTimeoutRef.current = setTimeout(() => {
        setShowCopiedFeedback(false);
      }, 1500); // Hide after 1.5 seconds
    }
  }, [channelValues, activeChannels]);

  const handlePasteFixture = useCallback((fixtureId: string) => {
    if (!copiedChannelValues) return;

    const currentValues = channelValues.get(fixtureId);
    if (!currentValues) return;

    // Paste values for each channel (up to the minimum of copied values or current fixture channels)
    const channelCount = Math.min(copiedChannelValues.length, currentValues.length);

    // If using shared state, delegate channel changes to parent using batch handler
    if (useSharedState && sharedState) {
      // Batch all channel value changes to avoid multiple re-renders and undo entries
      const changes: Array<{fixtureId: string, channelIndex: number, value: number}> = [];
      for (let channelIndex = 0; channelIndex < channelCount; channelIndex++) {
        changes.push({ fixtureId, channelIndex, value: copiedChannelValues[channelIndex] });
      }
      sharedState.onBatchChannelValueChange(changes);

      // Also paste active channels state if available
      if (copiedActiveChannels !== null) {
        for (let channelIndex = 0; channelIndex < channelCount; channelIndex++) {
          sharedState.onToggleChannelActive(fixtureId, channelIndex, copiedActiveChannels.has(channelIndex));
        }
      }
      return;
    }

    // Local state management
    const newValues = [...currentValues];
    for (let channelIndex = 0; channelIndex < channelCount; channelIndex++) {
      newValues[channelIndex] = copiedChannelValues[channelIndex];
    }

    // Update local state for channel values
    setLocalChannelValues(prev => {
      const newMap = new Map(prev);
      newMap.set(fixtureId, newValues);
      return newMap;
    });

    // Also paste active channels state if available
    if (copiedActiveChannels !== null) {
      setLocalActiveChannels(prev => {
        const newMap = new Map(prev);
        // Create a new set with only the channels that exist in the target fixture
        const newActiveSet = new Set<number>();
        for (let channelIndex = 0; channelIndex < channelCount; channelIndex++) {
          if (copiedActiveChannels.has(channelIndex)) {
            newActiveSet.add(channelIndex);
          }
        }
        newMap.set(fixtureId, newActiveSet);
        return newMap;
      });
    }

    // Send preview updates if in preview mode
    if (previewMode && previewSessionId) {
      for (let channelIndex = 0; channelIndex < channelCount; channelIndex++) {
        updatePreviewChannel({
          variables: {
            sessionId: previewSessionId,
            fixtureId,
            channelIndex,
            value: copiedChannelValues[channelIndex],
          },
        });
      }
    }
  }, [copiedChannelValues, copiedActiveChannels, channelValues, useSharedState, sharedState, previewMode, previewSessionId, updatePreviewChannel]);

  // Helper to get available fixtures that aren't already in the look
  const availableFixtures = useMemo(() => {
    if (!projectFixturesData?.project?.fixtures || !look) return [];

    const lookFixtureIds = new Set(
      look.fixtureValues
        .filter((fv: LookFixtureValue) => !removedFixtures.has(fv.fixture.id))
        .map((fv: LookFixtureValue) => fv.fixture.id)
    );

    return projectFixturesData.project.fixtures.filter(
      (fixture: FixtureInstance) => !lookFixtureIds.has(fixture.id)
    );
  }, [projectFixturesData, look, removedFixtures]);

  // Helper to get the active fixtures in the look (including newly added ones)
  const activeFixtureValues = useMemo(() => {
    if (!look) return [];

    // Start with existing fixtures that haven't been removed
    const fixtures = look.fixtureValues.filter(
      (fv: LookFixtureValue) => !removedFixtures.has(fv.fixture.id)
    );

    // Build a set of existing fixture IDs for quick lookup
    const existingFixtureIds = new Set(fixtures.map((fv: LookFixtureValue) => fv.fixture.id));

    // Add newly selected fixtures (only if they don't already exist in the look)
    if (pendingAddIds.size > 0 && projectFixturesData?.project?.fixtures) {
      let nextLookOrder = fixtures.length + 1; // Start from the next available position
      pendingAddIds.forEach(fixtureId => {
        // Skip if fixture already exists in the look (prevents duplicates after save)
        if (existingFixtureIds.has(fixtureId)) {
          return;
        }

        const fixture = projectFixturesData.project.fixtures.find((f: FixtureInstance) => f.id === fixtureId);
        if (fixture) {
          // Create a new fixture value with default channel values
          const defaultValues = (fixture.channels || []).map((ch: InstanceChannel) => ch.defaultValue || 0);
          fixtures.push({
            id: `temp-${generateUUID()}-${fixtureId}`, // Temporary ID for new fixtures using browser-compatible UUID generator
            fixture: fixture,
            channels: denseToSparse(defaultValues), // Store in sparse format
            lookOrder: nextLookOrder++, // Use unique incrementing order values
          });
        }
      });
    }

    return fixtures;
  }, [look, removedFixtures, pendingAddIds, projectFixturesData]);

  const handleRemoveFixture = (fixtureId: string) => {
    // Get current channel values for undo
    const currentValues = channelValues.get(fixtureId);
    const wasPendingAdd = pendingAddIds.has(fixtureId);

    // Check current look state to determine if this fixture already exists on the server.
    // A fixture is "new" only if it's a pending add AND not in look.fixtureValues.
    const existsInLook = !!look?.fixtureValues?.some(
      (fv: LookFixtureValue) => fv.fixture.id === fixtureId
    );
    const wasNewFixture = wasPendingAdd && !existsInLook;

    // Push to undo stack - use parent's stack when in shared state mode
    const fixtureDelta: FixtureDelta = {
      fixtureId,
      channelValues: currentValues ? [...currentValues] : undefined,
      wasNewFixture,
    };
    const pushFn = (useSharedState && sharedState) ? sharedState.onPushAction : localUndoStack.pushAction;
    pushFn({
      type: 'FIXTURE_REMOVE',
      fixtureDeltas: [fixtureDelta],
      description: wasNewFixture ? 'Remove pending fixture' : 'Remove fixture',
    });

    // Use shared state callback when available, otherwise use local state
    if (useSharedState && sharedState) {
      sharedState.onRemoveFixture(fixtureId);
    } else {
      setLocalRemovedFixtures(prev => new Set([...prev, fixtureId]));
    }
    // Also remove from newly added if it was there
    setSelectedFixturesToAdd(prev => {
      const newSet = new Set(prev);
      newSet.delete(fixtureId);
      return newSet;
    });
  };

  // Uncheck fixtures in the add panel. If the parent already holds values for one,
  // it is in the list, so this removes it as the list's remove button does;
  // otherwise a save in the parent would still send it.
  const uncheckFixtures = (fixtureIds: string[]) => {
    setSelectedFixturesToAdd(prev => new Set(Array.from(prev).filter(id => !fixtureIds.includes(id))));
    if (sharedState) {
      fixtureIds
        .filter(id => pendingAddIds.has(id) && channelValues.has(id))
        .forEach(handleRemoveFixture);
    }
  };

  const handleAddFixtures = () => {
    // Initialize channel values for newly added fixtures
    if (selectedFixturesToAdd.size > 0 && projectFixturesData?.project?.fixtures) {
      // Build fixture deltas for undo stack
      const fixtureDeltas: FixtureDelta[] = [];

      if (useSharedState && sharedState) {
        // Use shared state pattern - send individual channel changes
        selectedFixturesToAdd.forEach(fixtureId => {
          const currentValues = channelValues.get(fixtureId);
          if (!currentValues) {
            const fixture = projectFixturesData.project.fixtures.find((f: FixtureInstance) => f.id === fixtureId);
            if (fixture) {
              const defaultValues = (fixture.channels || []).map((ch: InstanceChannel) => ch.defaultValue || 0);
              // Track for undo
              fixtureDeltas.push({ fixtureId, channelValues: defaultValues });
              // Send each channel value change individually
              defaultValues.forEach((value: number, index: number) => {
                sharedState.onChannelValueChange(fixtureId, index, value);
              });
            }
          }
        });
      } else {
        // Use local state pattern
        setChannelValues(prev => {
          const newMap = new Map(prev);
          selectedFixturesToAdd.forEach(fixtureId => {
            if (!newMap.has(fixtureId)) {
              const fixture = projectFixturesData.project.fixtures.find((f: FixtureInstance) => f.id === fixtureId);
              if (fixture) {
                const defaultValues = (fixture.channels || []).map((ch: InstanceChannel) => ch.defaultValue || 0);
                // Track for undo
                fixtureDeltas.push({ fixtureId, channelValues: defaultValues });
                newMap.set(fixtureId, defaultValues);
              }
            }
          });
          return newMap;
        });
      }

      // Push to undo stack - use parent's stack when in shared state mode
      if (fixtureDeltas.length > 0) {
        const pushFn = (useSharedState && sharedState) ? sharedState.onPushAction : localUndoStack.pushAction;
        pushFn({
          type: 'FIXTURE_ADD',
          fixtureDeltas,
          description: fixtureDeltas.length === 1 ? 'Add fixture' : `Add ${fixtureDeltas.length} fixtures`,
        });
      }
    }
    // The fixtures are already being shown via activeFixtureValues
    // Just close the add fixtures panel
    setShowAddFixtures(false);
  };

  const handleSortFixtures = async (sortField: 'name' | 'manufacturer' | 'channel', sortOrder: 'asc' | 'desc') => {
    if (!look) return;

    // Sort the active fixture values by the specified field
    const sortedFixtures = [...activeFixtureValues].sort((a, b) => {
      let valueA: string | number;
      let valueB: string | number;

      switch (sortField) {
        case 'name':
          valueA = a.fixture.name.toLowerCase();
          valueB = b.fixture.name.toLowerCase();
          break;
        case 'manufacturer':
          // Sort by manufacturer + model combined
          valueA = `${a.fixture.manufacturer} ${a.fixture.model}`.toLowerCase();
          valueB = `${b.fixture.manufacturer} ${b.fixture.model}`.toLowerCase();
          break;
        case 'channel':
          // Sort by universe first, then start channel
          valueA = a.fixture.universe * 1000 + a.fixture.startChannel;
          valueB = b.fixture.universe * 1000 + b.fixture.startChannel;
          break;
        default:
          return 0;
      }

      if (typeof valueA === 'string' && typeof valueB === 'string') {
        return sortOrder === 'asc' ? valueA.localeCompare(valueB) : valueB.localeCompare(valueA);
      } else {
        return sortOrder === 'asc' ? (valueA as number) - (valueB as number) : (valueB as number) - (valueA as number);
      }
    });

    // Create fixture orders for the sorted list
    const fixtureOrders = sortedFixtures.map((fv: LookFixtureValue, index: number) => ({
      fixtureId: fv.fixture.id,
      order: index + 1,
    }));

    try {
      await reorderLookFixtures({
        variables: {
          lookId: look.id,
          fixtureOrders,
        },
      });

      // Refresh look data to get updated order
      await refetchLook();
    } catch (error) {

      setError(`Failed to sort fixtures: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  };

  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;

    if (over && active.id !== over.id && look) {
      const oldIndex = activeFixtureValues.findIndex((fv: LookFixtureValue) => fv.fixture.id === active.id);
      const newIndex = activeFixtureValues.findIndex((fv: LookFixtureValue) => fv.fixture.id === over.id);

      if (oldIndex !== -1 && newIndex !== -1) {
        // Create new order for all fixtures in the look
        const newFixtureValues = arrayMove(activeFixtureValues, oldIndex, newIndex);

        // Update lookOrder for all fixtures
        // Type assertion needed because arrayMove returns unknown[] despite input being LookFixtureValue[]
        const fixtureOrders = (newFixtureValues as LookFixtureValue[]).map((fv: LookFixtureValue, index: number) => ({
          fixtureId: fv.fixture.id,
          order: index + 1,
        }));

        try {
          await reorderLookFixtures({
            variables: {
              lookId: look.id,
              fixtureOrders,
            },
          });

          // Refresh look data to get updated order
          await refetchLook();

        } catch {

          // Error is already handled by the mutation's onError handler
        }
      }
    }
  };

  // Remove fixtures that were deleted elsewhere; every other edit stays
  const removeDeletedFixtures = (fixtureIds: string[]) => {
    if (sharedState) {
      sharedState.onFixturesDeleted(fixtureIds);
      return;
    }
    const deleted = new Set(fixtureIds);
    const withoutDeletedKeys = <T,>(prev: Map<string, T>) =>
      new Map(Array.from(prev).filter(([id]) => !deleted.has(id)));
    setLocalDeletedFixtureIds(prev => new Set([...prev, ...fixtureIds]));
    localUndoStack.forgetFixtures(fixtureIds);
    setLocalChannelValues(withoutDeletedKeys);
    setLocalActiveChannels(withoutDeletedKeys);
    setInitialChannelValues(withoutDeletedKeys);
    setLocalRemovedFixtures(prev => new Set(Array.from(prev).filter(id => !deleted.has(id))));
  };

  /** The values as they would be sent now; `currentIds` are the existing fixtures, if known */
  const buildSaveInput = (currentIds: Set<string> | null) => {
    // Build fixture values from active fixtures
    // Convert dense format to sparse for mutation, but only include active channels
    const fixtureValues: SubmittedFixtureValue[] = activeFixtureValues.map((fixtureValue: LookFixtureValue) => {
      const fixtureId = fixtureValue.fixture.id;
      const localDense = channelValues.get(fixtureId);
      const fixtureActiveChannels = activeChannels.get(fixtureId);

      if (localDense) {
        // Convert dense to sparse, but filter to only include active channels
        const allChannels = denseToSparse(localDense);
        const filteredChannels = fixtureActiveChannels
          ? allChannels.filter(ch => fixtureActiveChannels.has(ch.offset))
          : allChannels; // If no active tracking, include all
        return {
          fixtureId,
          channels: filteredChannels,
        };
      } else {
        // Fall back to existing channels, filtered by active state
        const existingChannels = fixtureValue.channels || [];
        const filteredChannels = fixtureActiveChannels
          ? existingChannels.filter((ch: { offset: number }) => fixtureActiveChannels.has(ch.offset))
          : existingChannels;
        return {
          fixtureId,
          channels: filteredChannels,
        };
      }
    });

    const restoredValues = lookData?.look
      ? findRestoredValues(
          lookData.look,
          deletedFixtureIds,
          currentIds,
          new Set(fixtureValues.map((value) => value.fixtureId))
        )
      : [];

    return {
      lookId: look?.id,
      fixtureValues: [...fixtureValues, ...restoredValues],
      lookFixtureValues: look?.fixtureValues ?? [],
      name: lookName,
      description: lookDescription,
    };
  };

  // For a save that has to wait before it can collect the newest edits
  const buildSaveInputRef = useRef(buildSaveInput);
  useEffect(() => {
    buildSaveInputRef.current = buildSaveInput;
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!look || savingRef.current) return;

    setError(null);
    setSaveMessage(null);

    const projectId = look.project?.id;
    // The reply to the ID query also makes the editor forget pending adds that
    // were deleted, so remember them now for the notice and the parent's cleanup
    const pendingAddIdsAtSave = Array.from(pendingAddIds);
    let submitted: SubmittedFixtureValue[] = [];
    let droppedIds: string[] = [];
    let lookFixtureValues: LookFixtureValue[] = [];
    savingRef.current = true;
    setSaving(true);
    try {
      const currentIds = await fetchProjectFixtureIds(client, projectId);
      // Only now, so that edits made while waiting are saved too. If another
      // look was opened meanwhile, its values must not go into this one.
      let saveInput = buildSaveInputRef.current(currentIds);
      if (saveInput.lookId !== look.id) saveInput = buildSaveInput(currentIds);
      lookFixtureValues = saveInput.lookFixtureValues;
      // Leave out fixtures that were deleted elsewhere: the server rejects the
      // whole save if even one is unknown
      ({ kept: submitted, droppedIds } = splitByCurrentFixtures<SubmittedFixtureValue>(
        saveInput.fixtureValues,
        currentIds
      ));
      const deletedAddIds = pendingAddIdsAtSave.filter(id => currentIds !== null && !currentIds.has(id));
      droppedIds = Array.from(new Set([...droppedIds, ...deletedAddIds]));

      await updateLook({
        variables: {
          id: look.id,
          input: {
            // A look needs a name, so one that is empty while it is being retyped
            // is not sent
            name: saveInput.name.trim() ? saveInput.name : lookName,
            description: saveInput.description || undefined,
            fixtureValues: submitted,
          },
        },
      });

      setLocalDeletedFixtureIds(new Set());
      if (droppedIds.length > 0) {
        localUndoStack.forgetFixtures(droppedIds);
        setSaveMessage({ kind: 'notice', text: STALE_FIXTURES_NOTICE });
      }
      if (droppedIds.length > 0 || sharedState?.isRecoveryPending()) {
        // The parent still holds the deleted fixtures or the edits it protected
        await sharedState?.onRecoveredSave(droppedIds).catch((reloadError) => {
          // The look is saved, so this is not a failed save
          console.error('Failed to reload look after save:', reloadError);
        });
      }
    } catch (saveError) {
      let staleFixturesRemoved = false;
      // A fixture may have been deleted between the check and the save
      if (isMissingFixtureError(saveError)) {
        sharedState?.onBeforeRecoveryRefetch();
        // Not refetchLook(): that would reset the name, description and pending adds
        const editedIds = findEditedFixtureIds(submitted, lookFixtureValues);
        const deletedIds = await findFixturesDeletedElsewhere(client, {
          lookId: look.id,
          projectId,
          submittedIds: submitted.map((value) => value.fixtureId),
          previousLookIds: new Set(lookFixtureValues.map((fv) => fv.fixture.id)),
          editedIds,
        });
        // The fixtures left out before the save are gone too, but they can't be
        // the reason why the server rejected it
        staleFixturesRemoved = deletedIds.length > 0;
        if (staleFixturesRemoved || droppedIds.length > 0) {
          removeDeletedFixtures([...droppedIds, ...deletedIds]);
        }
        // An edited fixture that someone only took out of the look becomes a
        // pending add, so its edits stay. If it is still in the look, it is not
        // added (parent), or the effect that clears saved pending adds removes it.
        const keptIds = findKeptFixtureIds(submitted, lookFixtureValues, editedIds, deletedIds);
        if (sharedState) {
          sharedState.onEditsKept(keptIds);
        } else if (keptIds.length > 0) {
          setSelectedFixturesToAdd(prev => new Set([...prev, ...keptIds]));
        }
      }
      setSaveMessage({
        kind: 'error',
        text: staleFixturesRemoved ? STALE_FIXTURES_ERROR : getSaveErrorMessage(saveError),
      });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  // Helper function to apply all current look values to preview
  const applyAllChannelValuesToPreview = async (sessionId: string) => {
    if (!look) return;

    try {
      await initializePreviewWithLook({
        variables: {
          sessionId,
          lookId: look.id,
        },
      });
    } catch {

      setPreviewError('Failed to initialize preview with look values');
    }
  };

  const handleTogglePreview = async () => {
    if (previewMode && previewSessionId) {
      // Cancel preview session
      await cancelPreviewSession({
        variables: { sessionId: previewSessionId },
      });
    } else if (look?.project?.id) {
      // Start preview session
      const result = await startPreviewSession({
        variables: { projectId: look.project.id },
      });

      // Apply all current look values to the preview session
      if (result.data?.startPreviewSession?.id) {
        await applyAllChannelValuesToPreview(result.data.startPreviewSession.id);
      }
    }
  };

  // Actually perform the close action
  const performClose = useCallback(async () => {
    // Cancel preview session if active
    if (previewMode && previewSessionId) {
      await cancelPreviewSession({
        variables: { sessionId: previewSessionId },
      });
    }

    // Clean up copy feedback timeout
    if (copyFeedbackTimeoutRef.current) {
      clearTimeout(copyFeedbackTimeoutRef.current);
    }

    // Reset local state (only affects local state, not shared state managed by parent)
    setLocalChannelValues(new Map());
    setLocalActiveChannels(new Map());
    setLookName('');
    setLookDescription('');
    setError(null);
    setSaveMessage(null);
    setPreviewError(null);
    setShowAddFixtures(false);
    setSelectedFixturesToAdd(new Set());
    setLocalRemovedFixtures(new Set());
    setShowSortDropdown(false);
    clearHistory();

    if (onClose) {
      onClose();
    }
  }, [previewMode, previewSessionId, cancelPreviewSession, clearHistory, onClose, setSaveMessage]);

  // Close handler - checks for unsaved changes
  const handleClose = useCallback(() => {
    if (isDirty) {
      setShowUnsavedModal(true);
      return;
    }
    performClose();
  }, [isDirty, performClose]);

  // Modal handlers for unsaved changes dialog
  const handleModalSave = useCallback(async () => {
    // Trigger the form submit using the form ref
    if (formRef.current) {
      formRef.current.requestSubmit();
    }
    setShowUnsavedModal(false);
    // Note: handleSubmit will call handleClose after successful save
  }, []);

  const handleModalDiscard = useCallback(async () => {
    setShowUnsavedModal(false);
    await performClose();
  }, [performClose]);

  const handleModalCancel = useCallback(() => {
    setShowUnsavedModal(false);
  }, []);

  // Keyboard shortcuts for undo/redo
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Check for Cmd (Mac) or Ctrl (Windows/Linux)
      const isCmdOrCtrl = e.metaKey || e.ctrlKey;

      // Ignore if user is typing in an input field
      const target = e.target as HTMLElement;
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') {
        return;
      }

      if (isCmdOrCtrl && e.key === 'z' && !e.shiftKey) {
        // Undo: Cmd+Z or Ctrl+Z
        e.preventDefault();
        handleUndo();
      } else if (isCmdOrCtrl && e.key === 'z' && e.shiftKey) {
        // Redo: Cmd+Shift+Z or Ctrl+Shift+Z
        e.preventDefault();
        handleRedo();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [handleUndo, handleRedo]);

  if (loading) {
    return (
      <div className="h-full flex items-center justify-center bg-white dark:bg-gray-900">
        <p className="text-gray-600 dark:text-gray-400">Loading look...</p>
      </div>
    );
  }

  if (!look) {
    return (
      <div className="h-full flex items-center justify-center bg-white dark:bg-gray-900">
        <p className="text-red-600 dark:text-red-400">Look not found</p>
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto bg-white dark:bg-gray-900">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
        <form ref={formRef} onSubmit={handleSubmit}>
          <div className="mb-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-medium text-gray-900 dark:text-white">
                Edit Look
              </h3>
              {isLookCurrentlyActive && (
                <div className="flex items-center space-x-2 px-3 py-1 bg-green-100 dark:bg-green-900/30 border border-green-200 dark:border-green-800 rounded-full">
                  <div className="w-2 h-2 bg-green-500 rounded-full animate-pulse" />
                  <span className="text-xs font-medium text-green-800 dark:text-green-200">
                    LIVE EDITING - Changes apply immediately
                  </span>
                </div>
              )}
            </div>

            <div className="space-y-4">
              <div>
                <label htmlFor="look-name" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                  Look Name *
                </label>
                <input
                  id="look-name"
                  type="text"
                  value={lookName}
                  onChange={(e) => setLookName(e.target.value)}
                  placeholder="Enter look name..."
                  required
                  className="block w-full rounded-md border-gray-300 dark:border-gray-600 shadow-sm focus:border-blue-500 focus:ring-blue-500 sm:text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                />
              </div>

              <div>
                <label htmlFor="look-description" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                  Description
                </label>
                <textarea
                  id="look-description"
                  value={lookDescription}
                  onChange={(e) => setLookDescription(e.target.value)}
                  placeholder="Optional description..."
                  rows={2}
                  className="block w-full rounded-md border-gray-300 dark:border-gray-600 shadow-sm focus:border-blue-500 focus:ring-blue-500 sm:text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                />
              </div>

              {/* Actions bar with undo/redo, dirty indicator, and save button */}
              <div className="flex items-center justify-between pt-2">
                {/* Undo/Redo buttons */}
                <div className="flex items-center space-x-1">
                  <button
                    type="button"
                    onClick={handleUndo}
                    disabled={!canUndo}
                    className="p-2 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-md transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                    title="Undo (Cmd+Z)"
                  >
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 10h10a8 8 0 018 8v2M3 10l6 6m-6-6l6-6" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    onClick={handleRedo}
                    disabled={!canRedo}
                    className="p-2 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-md transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                    title="Redo (Cmd+Shift+Z)"
                  >
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 10h-10a8 8 0 00-8 8v2M21 10l-6 6m6-6l-6-6" />
                    </svg>
                  </button>
                </div>

                {/* Dirty indicator and Save button */}
                <div className="flex items-center space-x-3">
                  {isDirty && (
                    <div className="flex items-center space-x-2">
                      <div className="w-2 h-2 rounded-full bg-yellow-400" />
                      <span className="text-sm text-yellow-600 dark:text-yellow-400">Unsaved changes</span>
                    </div>
                  )}
                  <button
                    type="submit"
                    disabled={saveInProgress || !lookName.trim()}
                    className="inline-flex justify-center rounded-md border border-transparent bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {saveInProgress ? 'Saving...' : 'Save Changes'}
                  </button>
                </div>
              </div>

              {/* Result of the last save */}
              {saveMessage && (
                <div ref={saveMessageRef}>
                  <LookSaveMessage
                    message={saveMessage}
                    onDismiss={() => setSaveMessage(null)}
                    className="flex rounded-md"
                    testId="channel-list-save-message"
                  />
                </div>
              )}

              {/* Preview Mode Toggle */}
              <div className="flex items-center justify-between p-4 bg-gray-100 dark:bg-gray-700/50 rounded-lg border border-gray-300 dark:border-gray-600">
                <div className="flex items-center space-x-3">
                  <div className={`w-3 h-3 rounded-full ${previewMode ? 'bg-blue-400 animate-pulse' : 'bg-gray-400'}`} />
                  <div>
                    <h4 className="text-sm font-medium text-gray-900 dark:text-white">
                      Preview Mode
                    </h4>
                    <p className="text-xs text-gray-600 dark:text-gray-400">
                      {isLookCurrentlyActive
                        ? (previewMode
                            ? 'Preview mode active (look is also LIVE - saved changes apply immediately)'
                            : 'Look is LIVE - saved changes apply immediately. Preview mode for testing changes.')
                        : (previewMode
                            ? 'Changes are sent to DMX output in real-time for testing'
                            : 'Enable to see changes live while editing (for testing only)')
                      }
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleTogglePreview}
                  className={`relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 ${
                    previewMode ? 'bg-blue-600' : 'bg-gray-600'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                      previewMode ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
            </div>
          </div>

          {error && (
            <div className="mb-4 p-4 bg-red-900/20 border border-red-800 rounded-lg">
              <div className="flex">
                <div className="flex-shrink-0">
                  <svg className="h-5 w-5 text-red-400" viewBox="0 0 20 20" fill="currentColor">
                    <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd" />
                  </svg>
                </div>
                <div className="ml-3">
                  <h3 className="text-sm font-medium text-red-200">
                    Error updating look
                  </h3>
                  <div className="mt-2 text-sm text-red-300">
                    <p className="whitespace-pre-wrap select-all">{error}</p>
                  </div>
                </div>
              </div>
            </div>
          )}

          {previewError && (
            <div className="mb-4 p-4 bg-orange-900/20 border border-orange-800 rounded-lg">
              <div className="flex">
                <div className="flex-shrink-0">
                  <svg className="h-5 w-5 text-orange-400" viewBox="0 0 20 20" fill="currentColor">
                    <path fillRule="evenodd" d="M8.485 2.495c.673-1.167 2.357-1.167 3.03 0l6.28 10.875c.673 1.167-.17 2.625-1.516 2.625H3.72c-1.347 0-2.189-1.458-1.515-2.625L8.485 2.495zM10 5a.75.75 0 01.75.75v3.5a.75.75 0 01-1.5 0v-3.5A.75.75 0 0110 5zm0 9a1 1 0 100-2 1 1 0 000 2z" clipRule="evenodd" />
                  </svg>
                </div>
                <div className="ml-3">
                  <h3 className="text-sm font-medium text-orange-200">
                    Preview mode error
                  </h3>
                  <div className="mt-2 text-sm text-orange-300">
                    <p>{previewError}</p>
                  </div>
                </div>
              </div>
            </div>
          )}

          <div className="mb-4 flex items-center justify-between">
            <div className="text-sm text-gray-700 dark:text-gray-400">
              Total fixtures in look: {activeFixtureValues.length}
            </div>
            <div className="flex items-center gap-2">
              {/* Sort dropdown */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setShowSortDropdown(!showSortDropdown)}
                  className="inline-flex items-center px-2 py-1 text-xs font-medium rounded text-gray-700 dark:text-gray-300 bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 transition-colors"
                  title="Sort fixtures"
                >
                  <svg className="w-3 h-3 mr-1" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2H5a2 2 0 00-2-2v0a2 2 0 012-2h14a2 2 0 012 2v0" />
                  </svg>
                  Sort
                  <svg className="w-3 h-3 ml-1" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                  </svg>
                </button>

                {showSortDropdown && (
                  <div className="absolute right-0 z-10 mt-2 w-48 bg-white dark:bg-gray-800 rounded-md shadow-lg ring-1 ring-gray-300 dark:ring-gray-600">
                    <div className="py-1" role="menu">
                      {/* Sort by Name */}
                      <button
                        type="button"
                        onClick={() => { handleSortFixtures('name', 'asc'); setShowSortDropdown(false); }}
                        className="flex items-center w-full px-4 py-2 text-xs text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"
                      >
                        <svg className="w-3 h-3 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 4h13M3 8h9m-9 4h9m0 0l4-4m0 4l4 4M3 16h6m-6 4h6" />
                        </svg>
                        Name (A-Z)
                      </button>
                      <button
                        type="button"
                        onClick={() => { handleSortFixtures('name', 'desc'); setShowSortDropdown(false); }}
                        className="flex items-center w-full px-4 py-2 text-xs text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"
                      >
                        <svg className="w-3 h-3 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 4h6m0 0V2m0 2v2m0-2h9M3 8h9m-9 4h9m0 0l4-4m0 4l4 4M3 16h13M3 20h9" />
                        </svg>
                        Name (Z-A)
                      </button>

                      {/* Sort by Manufacturer/Model */}
                      <button
                        type="button"
                        onClick={() => { handleSortFixtures('manufacturer', 'asc'); setShowSortDropdown(false); }}
                        className="flex items-center w-full px-4 py-2 text-xs text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"
                      >
                        <svg className="w-3 h-3 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19.428 15.428a2 2 0 00-1.022-.547l-2.387-.477a6 6 0 00-3.86.517l-.318.158a6 6 0 01-3.86.517L6.05 15.21a2 2 0 00-1.806.547M8 4h8l-1 1v5.172a2 2 0 00.586 1.414l5 5c1.26 1.26.367 3.414-1.415 3.414H4.828c-1.782 0-2.674-2.154-1.414-3.414l5-5A2 2 0 009 10.172V5L8 4z" />
                        </svg>
                        Manufacturer (A-Z)
                      </button>
                      <button
                        type="button"
                        onClick={() => { handleSortFixtures('manufacturer', 'desc'); setShowSortDropdown(false); }}
                        className="flex items-center w-full px-4 py-2 text-xs text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"
                      >
                        <svg className="w-3 h-3 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19.428 15.428a2 2 0 00-1.022-.547l-2.387-.477a6 6 0 00-3.86.517l-.318.158a6 6 0 01-3.86.517L6.05 15.21a2 2 0 00-1.806.547M8 4h8l-1 1v5.172a2 2 0 00.586 1.414l5 5c1.26 1.26.367 3.414-1.415 3.414H4.828c-1.782 0-2.674-2.154-1.414-3.414l5-5A2 2 0 009 10.172V5L8 4z" />
                        </svg>
                        Manufacturer (Z-A)
                      </button>

                      {/* Sort by Channel */}
                      <button
                        type="button"
                        onClick={() => { handleSortFixtures('channel', 'asc'); setShowSortDropdown(false); }}
                        className="flex items-center w-full px-4 py-2 text-xs text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"
                      >
                        <svg className="w-3 h-3 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 16V4m0 0L3 8m4-4l4 4m6 0v12m0 0l4-4m-4 4l-4-4" />
                        </svg>
                        Channel (Low-High)
                      </button>
                      <button
                        type="button"
                        onClick={() => { handleSortFixtures('channel', 'desc'); setShowSortDropdown(false); }}
                        className="flex items-center w-full px-4 py-2 text-xs text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"
                      >
                        <svg className="w-3 h-3 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 8V20m0 0l4-4m-4 4l-4-4m-6-8v12m0 0L3 16m4 4l4-4" />
                        </svg>
                        Channel (High-Low)
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => setShowAddFixtures(!showAddFixtures)}
                className="inline-flex items-center px-3 py-1.5 text-sm font-medium rounded-md text-blue-400 bg-blue-900/20 hover:bg-blue-900/30 transition-colors"
              >
                <svg className="w-4 h-4 mr-1.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
                </svg>
                Add Fixtures
              </button>
            </div>
          </div>

          {/* Add Fixtures Panel */}
          {showAddFixtures && (
            <div className="mb-4 p-4 bg-gray-100 dark:bg-gray-700/50 rounded-lg border border-gray-300 dark:border-gray-600">
              <div className="flex items-center justify-between mb-3">
                <h4 className="text-sm font-medium text-gray-900 dark:text-white">
                  Available Fixtures
                  {pendingAddIds.size > 0 && (
                    <span className="ml-2 text-xs font-normal text-blue-400">
                      ({pendingAddIds.size} selected)
                    </span>
                  )}
                </h4>
                {availableFixtures.length > 0 && (
                  <label className="flex items-center space-x-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={pendingAddIds.size === availableFixtures.length}
                      onChange={(e) => {
                        if (e.target.checked) {
                          // Select all
                          setSelectedFixturesToAdd(new Set(availableFixtures.map((f: FixtureInstance) => f.id)));
                        } else {
                          // Deselect all
                          uncheckFixtures(Array.from(pendingAddIds));
                        }
                        setLastClickedFixtureIndex(null);
                      }}
                      className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                    />
                    <span className="text-xs text-gray-700 dark:text-gray-300">Select All</span>
                  </label>
                )}
              </div>
              {availableFixtures.length === 0 ? (
                <p className="text-sm text-gray-400">All project fixtures are already in this look</p>
              ) : (
                <>
                  <div className="max-h-48 overflow-y-auto mb-3 space-y-2">
                    {availableFixtures.map((fixture: FixtureInstance, index: number) => (
                      <label
                        key={fixture.id}
                        className="flex items-center p-2 hover:bg-gray-600/50 rounded cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={pendingAddIds.has(fixture.id)}
                          onChange={(e) => {
                            const isChecked = e.target.checked;
                            const isShiftClick = (e.nativeEvent as MouseEvent).shiftKey;

                            // Normal click - toggle single fixture
                            let toggledIds = [fixture.id];
                            // Handle shift-click for range selection
                            if (isShiftClick && lastClickedFixtureIndex !== null && lastClickedFixtureIndex !== index) {
                              const start = Math.min(lastClickedFixtureIndex, index);
                              const end = Math.max(lastClickedFixtureIndex, index);
                              toggledIds = availableFixtures
                                .slice(start, end + 1)
                                .map((f: FixtureInstance) => f.id);
                            }

                            if (isChecked) {
                              setSelectedFixturesToAdd(prev => new Set([...prev, ...toggledIds]));
                            } else {
                              uncheckFixtures(toggledIds);
                            }

                            // Update last clicked index
                            setLastClickedFixtureIndex(index);
                          }}
                          className="mr-3 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                        />
                        <div className="flex-1">
                          <div className="text-sm font-medium text-gray-900 dark:text-white">
                            {fixture.name}
                          </div>
                          <div className="text-xs text-gray-400">
                            {formatFixtureInfo(fixture)}
                          </div>
                        </div>
                      </label>
                    ))}
                  </div>
                  <div className="flex justify-end space-x-2">
                    <button
                      type="button"
                      onClick={() => {
                        setShowAddFixtures(false);
                        setSelectedFixturesToAdd(new Set());
                      }}
                      className="px-3 py-1.5 text-sm font-medium text-gray-700 dark:text-gray-300 bg-gray-200 dark:bg-gray-700 border border-gray-300 dark:border-gray-600 rounded-md hover:bg-gray-300 dark:hover:bg-gray-600"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={handleAddFixtures}
                      disabled={pendingAddIds.size === 0}
                      className="px-3 py-1.5 text-sm font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      Add {pendingAddIds.size > 0 && `(${pendingAddIds.size})`}
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          <div className="mb-6 bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-700 rounded-lg">
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragEnd={handleDragEnd}
            >
              <SortableContext
                items={activeFixtureValues.map((fv: LookFixtureValue) => fv.fixture.id)}
                strategy={verticalListSortingStrategy}
              >
                <div className="divide-y divide-gray-700">
                  {activeFixtureValues.map((fixtureValue: LookFixtureValue, index: number) => (
                    <SortableFixtureRow
                      key={`${fixtureValue.id}-${index}`}
                      fixtureValue={fixtureValue}
                      index={index}
                      channelValues={channelValues}
                      formatFixtureInfo={formatFixtureInfo}
                      handleChannelValueChange={handleChannelValueChange}
                      handleColorSwatchClick={handleColorSwatchClick}
                      handleCopyFixture={handleCopyFixture}
                      handlePasteFixture={handlePasteFixture}
                      handleRemoveFixture={handleRemoveFixture}
                      hasCopiedValues={copiedChannelValues !== null}
                      isHighlighted={fixtureValue.fixture.id === highlightedFixtureId}
                      highlightedChannelIndex={fixtureValue.fixture.id === selectedEditFixtureId ? highlightedChannelIndex : undefined}
                      isExpanded={expandedFixtures.has(fixtureValue.fixture.id)}
                      onToggleExpand={() => {
                        setExpandedFixtures(prev => {
                          const newSet = new Set(prev);
                          if (newSet.has(fixtureValue.fixture.id)) {
                            newSet.delete(fixtureValue.fixture.id);
                          } else {
                            newSet.add(fixtureValue.fixture.id);
                          }
                          return newSet;
                        });
                      }}
                      isChannelActive={isChannelActive}
                      handleToggleChannelActive={handleToggleChannelActive}
                    />
                  ))}
                </div>
              </SortableContext>
            </DndContext>
          </div>
        </form>
      </div>

      {/* Copy feedback toast */}
      {showCopiedFeedback && (
        <div className="fixed top-4 right-4 z-50 bg-gray-800 border border-gray-600 rounded-lg shadow-xl px-4 py-2 flex items-center space-x-2 transition-all duration-200 animate-in fade-in slide-in-from-right-5">
          <svg className="h-5 w-5 text-green-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
          </svg>
          <span className="text-white font-medium">Copied!</span>
          <span className="text-gray-400 text-sm">
            ({copiedChannelValues?.length || 0} channel{copiedChannelValues && copiedChannelValues.length > 1 ? 's' : ''})
          </span>
        </div>
      )}

      {/* Color Picker Modal */}
      <ColorPickerModal
        isOpen={colorPickerOpen}
        onClose={() => setColorPickerOpen(false)}
        currentColor={tempColor}
        onColorChange={handleColorChange}
        onColorSelect={handleColorSelect}
        intensity={tempIntensity}
        onIntensityChange={handleIntensityChange}
        showIntensity={true}
      />

      {/* Unsaved Changes Modal */}
      <UnsavedChangesModal
        isOpen={showUnsavedModal}
        onSave={handleModalSave}
        onDiscard={handleModalDiscard}
        onCancel={handleModalCancel}
        saveInProgress={saveInProgress}
      />
    </div>
  );
}
