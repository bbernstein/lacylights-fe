/**
 * Playback shortcuts of the player next to the real menus and dialogs that
 * open over it. The assertions are on the operations sent to the server: a
 * key meant for a menu must never change what is live.
 */
import { useState } from "react";
import { act, createEvent, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  ApolloClient,
  ApolloLink,
  ApolloProvider,
  InMemoryCache,
  Observable,
} from "@apollo/client";
import CueListPlayer from "../CueListPlayer";
import ExportMenuButton from "../ExportMenuButton";
import BottomSheet from "../BottomSheet";
import { DataExportTable } from "@/generated/graphql";

jest.mock("../../hooks/useCueListPlayback", () => ({
  useCueListPlayback: () => ({
    playbackStatus: {
      cueListId: "cl1",
      currentCueIndex: 1,
      isPlaying: true,
      isPaused: false,
      isFading: false,
      currentCue: null,
      fadeProgress: 100,
      lastUpdated: "2023-01-01T12:00:00Z",
    },
  }),
}));
jest.mock("@/hooks/useMediaQuery", () => ({ useIsMobile: () => false }));
jest.mock("../../contexts/WebSocketContext", () => ({
  useWebSocket: () => ({
    connectionState: "connected",
    isStale: false,
    reconnect: jest.fn(),
    disconnect: jest.fn(),
    ensureConnection: () => Promise.resolve(),
  }),
}));
jest.mock("../../contexts/StreamDockContext", () => {
  const streamDock = {
    registerCuePlayerHandlers: jest.fn(),
    publishCueListState: jest.fn(),
  };
  return { useStreamDock: () => streamDock };
});
jest.mock("../../contexts/UserModeContext", () => ({
  useUserMode: () => ({ canEditContent: true, canPlayback: true, canView: true }),
}));

const PLAYBACK_OPERATIONS = [
  "StartCueList",
  "NextCue",
  "PreviousCue",
  "GoToCue",
  "StopCueList",
  "ResumeCueList",
  "FadeToBlack",
];

const cue = (n: number) => ({
  __typename: "Cue",
  id: `cue-${n}`,
  name: `Cue name ${n}`,
  cueNumber: n,
  look: { __typename: "Look", id: `look-${n}`, name: `Look ${n}` },
  fadeInTime: 1,
  fadeOutTime: 1,
  followTime: null,
  notes: "",
  skip: false,
});

const cueList = {
  __typename: "CueList",
  id: "cl1",
  name: "Main",
  description: "",
  loop: false,
  createdAt: "2023-01-01T12:00:00Z",
  updatedAt: "2023-01-01T12:00:00Z",
  project: { __typename: "Project", id: "p1", name: "Show" },
  cues: [cue(1), cue(2), cue(3)],
};

function Dialog() {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <>
      <button onClick={() => setIsOpen(true)}>Open dialog</button>
      <BottomSheet isOpen={isOpen} onClose={() => setIsOpen(false)} title="Edit">
        <button>Save</button>
      </BottomSheet>
    </>
  );
}

/** Renders the player and returns the names of the playback operations sent. */
async function renderPlayer() {
  const sent: string[] = [];
  const link = new ApolloLink(
    (operation) =>
      new Observable((observer) => {
        sent.push(operation.operationName);
        // Only the cue list is answered; the rest stays pending.
        if (operation.operationName === "GetCueList") {
          observer.next({ data: { cueList } });
          observer.complete();
        }
      }),
  );
  const client = new ApolloClient({
    link,
    cache: new InMemoryCache(),
    defaultOptions: { watchQuery: { errorPolicy: "all" } },
  });
  render(
    <ApolloProvider client={client}>
      <ExportMenuButton table={DataExportTable.CueListDetails} scopeId="cl1" projectId="p1" />
      <Dialog />
      <CueListPlayer cueListId="cl1" />
    </ApolloProvider>,
  );
  await screen.findByTitle("Stop (Esc)");
  return () => sent.filter((name) => PLAYBACK_OPERATIONS.includes(name));
}

/** Presses a key and lets the async shortcut handlers send their mutation. */
async function press(target: Element, key: string) {
  const event = createEvent.keyDown(target, { key });
  await act(async () => {
    fireEvent(target, event);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return event;
}

const SHORTCUT_KEYS = ["Enter", " ", "ArrowLeft", "ArrowRight", "Escape"];

describe("CueListPlayer shortcuts with menus and dialogs open", () => {
  beforeEach(() => {
    jest.spyOn(console, "error").mockImplementation();
    jest.spyOn(console, "warn").mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  it.each([
    ["Enter", "NextCue"],
    [" ", "NextCue"],
    ["ArrowRight", "NextCue"],
    ["ArrowLeft", "PreviousCue"],
    ["Escape", "StopCueList"],
  ])("runs playback for %p when nothing is open", async (key, operation) => {
    const playback = await renderPlayer();
    await press(document.body, key);
    await waitFor(() => expect(playback()).toEqual([operation]));
  });

  it.each(SHORTCUT_KEYS)("leaves %p in the Export menu to the menu", async (key) => {
    const playback = await renderPlayer();
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    const csv = screen.getByRole("menuitem", { name: "CSV" });
    expect(csv).toHaveFocus();

    const event = await press(csv, key);

    expect(playback()).toEqual([]);
    // preventDefault() on Enter / Space would keep the item from activating.
    if (key === "Enter" || key === " ") expect(event.defaultPrevented).toBe(false);
  });

  it("closes the Export menu without stopping playback when focus is outside it", async () => {
    const playback = await renderPlayer();
    fireEvent.click(screen.getByRole("button", { name: "Export" }));

    await press(document.body, "Escape");

    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(playback()).toEqual([]);
  });

  const openCueMenu = () => {
    const row = screen
      .getAllByText("Cue name 3")
      .map((el) => el.closest('div[class*="cursor-pointer"]'))
      .find(Boolean) as HTMLElement;
    fireEvent.contextMenu(row, { clientX: 50, clientY: 60 });
    return screen.getByRole("menu");
  };

  it.each(SHORTCUT_KEYS)("leaves %p in the cue context menu to the menu", async (key) => {
    const playback = await renderPlayer();
    openCueMenu();
    await press(screen.getByRole("menuitem", { name: "Edit Cue" }), key);
    expect(playback()).toEqual([]);
  });

  // The cue menu does not take focus when it opens, so this is the usual case.
  it("closes the cue context menu without stopping playback, then Escape stops again", async () => {
    const playback = await renderPlayer();
    openCueMenu();

    await press(document.body, "Escape");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(playback()).toEqual([]);

    await press(document.body, "Escape");
    await waitFor(() => expect(playback()).toEqual(["StopCueList"]));
  });

  // GO must keep working when a menu was opened by accident during a show.
  it("still runs GO from the page while an unfocused cue context menu is open", async () => {
    const playback = await renderPlayer();
    openCueMenu();
    await press(document.body, " ");
    await waitFor(() => expect(playback()).toEqual(["NextCue"]));
  });

  it.each(SHORTCUT_KEYS)("leaves %p on a dialog button to the dialog", async (key) => {
    const playback = await renderPlayer();
    fireEvent.click(screen.getByRole("button", { name: "Open dialog" }));
    await press(screen.getByRole("button", { name: "Save" }), key);
    expect(playback()).toEqual([]);
  });

  it("closes a dialog without stopping playback when focus is outside it", async () => {
    const playback = await renderPlayer();
    fireEvent.click(screen.getByRole("button", { name: "Open dialog" }));

    await press(document.body, "Escape");

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(playback()).toEqual([]);
  });
});
