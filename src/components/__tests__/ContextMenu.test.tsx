import React from 'react';
import { render, screen, fireEvent, createEvent, waitFor } from '@testing-library/react';
import ContextMenu, { ContextMenuOption } from '../ContextMenu';

describe('ContextMenu', () => {
  const mockOnDismiss = jest.fn();
  const defaultOptions: ContextMenuOption[] = [
    { label: 'Option 1', onClick: jest.fn() },
    { label: 'Option 2', onClick: jest.fn() },
    { label: 'Option 3', onClick: jest.fn() },
  ];

  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('rendering', () => {
    it('renders all menu options', () => {
      render(
        <ContextMenu
          x={100}
          y={100}
          options={defaultOptions}
          onDismiss={mockOnDismiss}
        />
      );

      expect(screen.getByText('Option 1')).toBeInTheDocument();
      expect(screen.getByText('Option 2')).toBeInTheDocument();
      expect(screen.getByText('Option 3')).toBeInTheDocument();
    });

    it('renders at specified position', () => {
      const { container } = render(
        <ContextMenu
          x={150}
          y={250}
          options={defaultOptions}
          onDismiss={mockOnDismiss}
        />
      );

      const menu = container.querySelector('[role="menu"]');
      expect(menu).toHaveStyle({ left: '150px', top: '250px' });
    });

    it('renders menu with correct role', () => {
      render(
        <ContextMenu
          x={100}
          y={100}
          options={defaultOptions}
          onDismiss={mockOnDismiss}
        />
      );

      expect(screen.getByRole('menu')).toBeInTheDocument();
    });

    it('renders options with menuitem role', () => {
      render(
        <ContextMenu
          x={100}
          y={100}
          options={defaultOptions}
          onDismiss={mockOnDismiss}
        />
      );

      const menuItems = screen.getAllByRole('menuitem');
      expect(menuItems).toHaveLength(3);
    });
  });

  describe('option interactions', () => {
    it('calls onClick handler when option is clicked', () => {
      const mockOnClick = jest.fn();
      const options: ContextMenuOption[] = [
        { label: 'Test Option', onClick: mockOnClick },
      ];

      render(
        <ContextMenu
          x={100}
          y={100}
          options={options}
          onDismiss={mockOnDismiss}
        />
      );

      fireEvent.click(screen.getByText('Test Option'));
      expect(mockOnClick).toHaveBeenCalledTimes(1);
    });

    it('dismisses menu after option click', () => {
      render(
        <ContextMenu
          x={100}
          y={100}
          options={defaultOptions}
          onDismiss={mockOnDismiss}
        />
      );

      fireEvent.click(screen.getByText('Option 1'));
      expect(mockOnDismiss).toHaveBeenCalledTimes(1);
    });

    it('does not call onClick for disabled option', () => {
      const mockOnClick = jest.fn();
      const options: ContextMenuOption[] = [
        { label: 'Disabled Option', onClick: mockOnClick, disabled: true },
      ];

      render(
        <ContextMenu
          x={100}
          y={100}
          options={options}
          onDismiss={mockOnDismiss}
        />
      );

      const button = screen.getByText('Disabled Option').closest('button');
      fireEvent.click(button!);
      expect(mockOnClick).not.toHaveBeenCalled();
    });

    it('does not dismiss menu when disabled option is clicked', () => {
      const options: ContextMenuOption[] = [
        { label: 'Disabled Option', onClick: jest.fn(), disabled: true },
      ];

      render(
        <ContextMenu
          x={100}
          y={100}
          options={options}
          onDismiss={mockOnDismiss}
        />
      );

      const button = screen.getByText('Disabled Option').closest('button');
      fireEvent.click(button!);
      expect(mockOnDismiss).not.toHaveBeenCalled();
    });

    it('renders option with icon', () => {
      const options: ContextMenuOption[] = [
        { label: 'With Icon', onClick: jest.fn(), icon: <span>🔥</span> },
      ];

      render(
        <ContextMenu
          x={100}
          y={100}
          options={options}
          onDismiss={mockOnDismiss}
        />
      );

      expect(screen.getByText('🔥')).toBeInTheDocument();
    });

    it('applies custom className to option', () => {
      const options: ContextMenuOption[] = [
        {
          label: 'Custom Class',
          onClick: jest.fn(),
          className: 'text-red-500',
        },
      ];

      render(
        <ContextMenu
          x={100}
          y={100}
          options={options}
          onDismiss={mockOnDismiss}
        />
      );

      const button = screen.getByText('Custom Class').closest('button');
      expect(button).toHaveClass('text-red-500');
    });
  });

  describe('dismissal behavior', () => {
    it('dismisses on Escape key', async () => {
      render(
        <ContextMenu
          x={100}
          y={100}
          options={defaultOptions}
          onDismiss={mockOnDismiss}
        />
      );

      // Wait for RAF to attach listeners
      await new Promise(resolve => requestAnimationFrame(() => resolve(undefined)));

      fireEvent.keyDown(document, { key: 'Escape' });
      expect(mockOnDismiss).toHaveBeenCalledTimes(1);
    });

    it('dismisses when clicking outside menu', async () => {
      render(
        <div>
          <div data-testid="outside">Outside</div>
          <ContextMenu
            x={100}
            y={100}
            options={defaultOptions}
            onDismiss={mockOnDismiss}
          />
        </div>
      );

      // The first press outside dismisses: listeners are attached as soon as
      // the menu mounts and no event is swallowed.
      fireEvent.mouseDown(screen.getByTestId('outside'));
      expect(mockOnDismiss).toHaveBeenCalledTimes(1);
    });

    it('does not dismiss when clicking inside menu', async () => {
      render(
        <ContextMenu
          x={100}
          y={100}
          options={defaultOptions}
          onDismiss={mockOnDismiss}
        />
      );

      const menu = screen.getByRole('menu');

      // Wait for RAF to attach listeners
      await waitFor(() => {
        fireEvent.mouseDown(menu);
      });

      // Should not dismiss when clicking the menu itself
      expect(mockOnDismiss).not.toHaveBeenCalled();
    });
  });

  describe('viewport positioning', () => {
    const originalInnerWidth = window.innerWidth;
    const originalInnerHeight = window.innerHeight;

    beforeEach(() => {
      // Mock window dimensions
      Object.defineProperty(window, 'innerWidth', {
        writable: true,
        configurable: true,
        value: 1024,
      });
      Object.defineProperty(window, 'innerHeight', {
        writable: true,
        configurable: true,
        value: 768,
      });
    });

    afterEach(() => {
      // Restore original dimensions
      Object.defineProperty(window, 'innerWidth', {
        writable: true,
        configurable: true,
        value: originalInnerWidth,
      });
      Object.defineProperty(window, 'innerHeight', {
        writable: true,
        configurable: true,
        value: originalInnerHeight,
      });
    });

    it('adjusts position when menu would go off right edge', () => {
      const { container } = render(
        <ContextMenu
          x={1000} // Near right edge
          y={100}
          options={defaultOptions}
          onDismiss={mockOnDismiss}
        />
      );

      const menu = container.querySelector('[role="menu"]') as HTMLElement;
      const leftValue = parseInt(menu.style.left);

      // Should be adjusted to fit within viewport (initialPosition estimate)
      // With estimated width of 200px, position should be adjusted from 1000
      expect(leftValue).toBeLessThanOrEqual(1000);
      // Should be at least the minimum margin from right edge (1024 - 200 - 10 = 814)
      expect(leftValue).toBeGreaterThanOrEqual(800);
    });

    it('adjusts position when menu would go off bottom edge', () => {
      const { container } = render(
        <ContextMenu
          x={100}
          y={750} // Near bottom edge
          options={defaultOptions}
          onDismiss={mockOnDismiss}
        />
      );

      const menu = container.querySelector('[role="menu"]') as HTMLElement;
      const topValue = parseInt(menu.style.top);

      // Should be adjusted to fit within viewport (initialPosition estimate)
      // With estimated height based on 3 options, position should be adjusted
      expect(topValue).toBeLessThanOrEqual(750);
      // Should fit within viewport
      expect(topValue).toBeGreaterThanOrEqual(10);
    });

    it('ensures menu does not go off left edge', () => {
      const { container } = render(
        <ContextMenu
          x={-50} // Off left edge
          y={100}
          options={defaultOptions}
          onDismiss={mockOnDismiss}
        />
      );

      const menu = container.querySelector('[role="menu"]') as HTMLElement;
      const leftValue = parseInt(menu.style.left);

      // Should be at least 10px from edge
      expect(leftValue).toBeGreaterThanOrEqual(10);
    });

    it('ensures menu does not go off top edge', () => {
      const { container } = render(
        <ContextMenu
          x={100}
          y={-50} // Off top edge
          options={defaultOptions}
          onDismiss={mockOnDismiss}
        />
      );

      const menu = container.querySelector('[role="menu"]') as HTMLElement;
      const topValue = parseInt(menu.style.top);

      // Should be at least 10px from edge
      expect(topValue).toBeGreaterThanOrEqual(10);
    });
  });

  describe('position updates', () => {
    it('updates position when x/y change', () => {
      const { container, rerender } = render(
        <ContextMenu
          x={100}
          y={100}
          options={defaultOptions}
          onDismiss={mockOnDismiss}
        />
      );

      const menu = container.querySelector('[role="menu"]') as HTMLElement;
      const initialLeft = parseInt(menu.style.left);
      const initialTop = parseInt(menu.style.top);

      // Position should be at or near requested position (may be adjusted for viewport)
      expect(initialLeft).toBeGreaterThanOrEqual(10); // At least minimum margin
      expect(initialTop).toBeGreaterThanOrEqual(10);

      rerender(
        <ContextMenu
          x={200}
          y={300}
          options={defaultOptions}
          onDismiss={mockOnDismiss}
        />
      );

      const newLeft = parseInt(menu.style.left);
      const newTop = parseInt(menu.style.top);

      // Position should have changed when x/y changed
      expect(newLeft).not.toBe(initialLeft);
      expect(newTop).not.toBe(initialTop);
      // New position should be at or near new requested position
      expect(newLeft).toBeGreaterThanOrEqual(10);
      expect(newTop).toBeGreaterThanOrEqual(10);
    });
  });
  describe('keyboard accessibility', () => {
    const options: ContextMenuOption[] = [
      { label: 'Disabled first', onClick: jest.fn(), disabled: true },
      { label: 'Alpha', onClick: jest.fn() },
      { label: 'Beta', onClick: jest.fn() },
      { label: 'Gamma', onClick: jest.fn() },
    ];

    it('does not move focus by default', () => {
      render(<ContextMenu x={0} y={0} options={options} onDismiss={mockOnDismiss} />);
      expect(document.body).toHaveFocus();
    });

    it('focuses the first enabled item when autoFocus is set', () => {
      render(<ContextMenu x={0} y={0} options={options} onDismiss={mockOnDismiss} autoFocus />);
      expect(screen.getByRole('menuitem', { name: 'Alpha' })).toHaveFocus();
    });

    it('moves focus between enabled items with arrow, Home and End keys', () => {
      render(<ContextMenu x={0} y={0} options={options} onDismiss={mockOnDismiss} autoFocus />);
      const alpha = screen.getByRole('menuitem', { name: 'Alpha' });
      const beta = screen.getByRole('menuitem', { name: 'Beta' });
      const gamma = screen.getByRole('menuitem', { name: 'Gamma' });

      fireEvent.keyDown(alpha, { key: 'ArrowDown' });
      expect(beta).toHaveFocus();
      fireEvent.keyDown(beta, { key: 'End' });
      expect(gamma).toHaveFocus();
      fireEvent.keyDown(gamma, { key: 'ArrowDown' });
      expect(alpha).toHaveFocus(); // wraps, skipping the disabled item
      fireEvent.keyDown(alpha, { key: 'ArrowUp' });
      expect(gamma).toHaveFocus(); // wraps backwards
      fireEvent.keyDown(gamma, { key: 'Home' });
      expect(alpha).toHaveFocus();
    });

    it('ignores navigation keys when no item is enabled', () => {
      render(
        <ContextMenu
          x={0}
          y={0}
          options={[{ label: 'Only', onClick: jest.fn(), disabled: true }]}
          onDismiss={mockOnDismiss}
          autoFocus
        />,
      );
      const menu = screen.getByRole('menu');
      expect(() => fireEvent.keyDown(menu, { key: 'ArrowDown' })).not.toThrow();
      expect(() => fireEvent.keyDown(menu, { key: 'End' })).not.toThrow();
      expect(mockOnDismiss).not.toHaveBeenCalled();
    });

    it('handles Escape inside the menu without letting it reach document listeners', async () => {
      const documentListener = jest.fn();
      document.addEventListener('keydown', documentListener);
      try {
        render(<ContextMenu x={0} y={0} options={options} onDismiss={mockOnDismiss} autoFocus />);
        await new Promise(resolve => requestAnimationFrame(() => resolve(undefined)));

        fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Alpha' }), { key: 'Escape' });

        expect(mockOnDismiss).toHaveBeenCalledTimes(1);
        expect(documentListener).not.toHaveBeenCalled();
      } finally {
        document.removeEventListener('keydown', documentListener);
      }
    });

    it('dismisses on Tab instead of letting focus leave the menu', () => {
      render(<ContextMenu x={0} y={0} options={options} onDismiss={mockOnDismiss} autoFocus />);
      const notPrevented = fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Alpha' }), { key: 'Tab' });
      expect(notPrevented).toBe(false);
      expect(mockOnDismiss).toHaveBeenCalledTimes(1);
    });

    it('restores focus to the previously focused element on close when autoFocus is set', () => {
      const { rerender } = render(
        <>
          <button>Trigger</button>
        </>,
      );
      const trigger = screen.getByRole('button', { name: 'Trigger' });
      trigger.focus();

      rerender(
        <>
          <button>Trigger</button>
          <ContextMenu x={0} y={0} options={options} onDismiss={mockOnDismiss} autoFocus />
        </>,
      );
      expect(screen.getByRole('menuitem', { name: 'Alpha' })).toHaveFocus();

      rerender(
        <>
          <button>Trigger</button>
        </>,
      );
      expect(trigger).toHaveFocus();
    });
  });

  describe('touch and pointer input', () => {
    const originalInnerWidth = window.innerWidth;
    const originalInnerHeight = window.innerHeight;

    const setWidth = (w: number) =>
      Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: w });
    const setHeight = (h: number) =>
      Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: h });

    afterEach(() => {
      setWidth(originalInnerWidth);
      setHeight(originalInnerHeight);
    });

    const nextFrame = () => new Promise(resolve => requestAnimationFrame(() => resolve(undefined)));

    const renderWithOutside = (props: Partial<React.ComponentProps<typeof ContextMenu>> = {}) =>
      render(
        <div>
          <div data-testid="outside">Outside</div>
          <ContextMenu x={100} y={100} options={defaultOptions} onDismiss={mockOnDismiss} {...props} />
        </div>,
      );

    it('dismisses on the first touch outside the menu (pointerdown then touchstart)', async () => {
      renderWithOutside();
      await nextFrame();

      const outside = screen.getByTestId('outside');
      fireEvent.pointerDown(outside, { pointerType: 'touch' });
      fireEvent.touchStart(outside);

      expect(mockOnDismiss).toHaveBeenCalledTimes(1);
    });

    it('dismisses on the first mouse press outside the menu (pointerdown then mousedown)', async () => {
      renderWithOutside();
      await nextFrame();

      const outside = screen.getByTestId('outside');
      fireEvent.pointerDown(outside, { pointerType: 'mouse' });
      fireEvent.mouseDown(outside);

      expect(mockOnDismiss).toHaveBeenCalledTimes(1);
    });

    it('dismisses on a lone outside pointerdown, without waiting for a frame', () => {
      renderWithOutside();

      fireEvent.pointerDown(screen.getByTestId('outside'), { pointerType: 'touch' });

      expect(mockOnDismiss).toHaveBeenCalledTimes(1);
    });

    it('dismisses on a lone outside mousedown or touchstart (fallbacks without pointer events)', () => {
      const { unmount } = renderWithOutside();
      fireEvent.mouseDown(screen.getByTestId('outside'));
      expect(mockOnDismiss).toHaveBeenCalledTimes(1);
      unmount();

      mockOnDismiss.mockClear();
      renderWithOutside();
      fireEvent.touchStart(screen.getByTestId('outside'));
      expect(mockOnDismiss).toHaveBeenCalledTimes(1);
    });

    it('dismisses only once for one press (pointerdown, then its mousedown / touchstart)', () => {
      renderWithOutside();

      const outside = screen.getByTestId('outside');
      fireEvent.pointerDown(outside, { pointerType: 'mouse' });
      fireEvent.mouseDown(outside);
      fireEvent.touchStart(outside);

      expect(mockOnDismiss).toHaveBeenCalledTimes(1);
    });

    it('dismisses on a mousedown that the pressed element stops (e.g. a look board button drag)', () => {
      const stop = (e: React.SyntheticEvent) => e.stopPropagation();
      render(
        <div>
          <div
            data-testid="stopper"
            onPointerDown={stop}
            onMouseDown={stop}
            onTouchStart={stop}
          >
            Look board button
          </div>
          <ContextMenu x={100} y={100} options={defaultOptions} onDismiss={mockOnDismiss} />
        </div>,
      );
      const stopper = screen.getByTestId('stopper');

      fireEvent.mouseDown(stopper);
      expect(mockOnDismiss).toHaveBeenCalledTimes(1);
    });

    it('dismisses on a touchstart that the pressed element stops (e.g. a look board button)', () => {
      const stop = (e: React.SyntheticEvent) => e.stopPropagation();
      render(
        <div>
          <div data-testid="stopper" onTouchStart={stop}>Look board button</div>
          <ContextMenu x={100} y={100} options={defaultOptions} onDismiss={mockOnDismiss} />
        </div>,
      );

      fireEvent.touchStart(screen.getByTestId('stopper'));
      expect(mockOnDismiss).toHaveBeenCalledTimes(1);
    });

    it('dismisses again on a later press if the menu stays mounted', () => {
      renderWithOutside();
      const outside = screen.getByTestId('outside');

      fireEvent.pointerDown(outside);
      fireEvent.pointerUp(outside);
      fireEvent.pointerDown(outside);

      expect(mockOnDismiss).toHaveBeenCalledTimes(2);
    });

    it('calls the latest onDismiss and keeps scroll dismissal armed across parent re-renders', async () => {
      const first = jest.fn();
      const latest = jest.fn();
      const { rerender } = render(
        <ContextMenu x={100} y={100} options={defaultOptions} onDismiss={first} dismissOnScroll />,
      );
      await nextFrame();

      // A parent re-render with a new inline onDismiss must not re-arm the
      // listeners (which would skip scroll events for a frame).
      rerender(<ContextMenu x={100} y={100} options={defaultOptions} onDismiss={latest} dismissOnScroll />);
      fireEvent.scroll(document);

      expect(latest).toHaveBeenCalledTimes(1);
      expect(first).not.toHaveBeenCalled();
    });

    describe('without pointer events (older touch browsers)', () => {
      const stampedAt = (create: (el: Element) => Event, el: Element, timeStamp: number) => {
        const event = create(el);
        Object.defineProperty(event, 'timeStamp', { value: timeStamp });
        fireEvent(el, event);
      };

      it('is not closed by the emulated mousedown after the touch that opened it from a long-press timer', () => {
        // The menu opened while the finger was still down (long-press timer);
        // lifting it ends the touch, and the browser then emulates a mouse press.
        renderWithOutside();
        const outside = screen.getByTestId('outside');
        const now = new Event('now').timeStamp;

        stampedAt(createEvent.touchEnd, outside, now);
        stampedAt(createEvent.mouseDown, outside, now + 5);
        stampedAt(createEvent.mouseUp, outside, now + 6);

        expect(mockOnDismiss).not.toHaveBeenCalled();

        // A real mouse press well after the touch still closes it.
        stampedAt(createEvent.mouseDown, outside, now + 5000);
        expect(mockOnDismiss).toHaveBeenCalledTimes(1);
      });

      it('is not closed by the emulated mousedown after the touchend that opened it', () => {
        function TouchEndOpener() {
          const [open, setOpen] = React.useState(false);
          return (
            <div>
              <div data-testid="canvas" onTouchEnd={() => setOpen(true)}>Canvas</div>
              {open && <ContextMenu x={10} y={10} options={defaultOptions} onDismiss={mockOnDismiss} />}
            </div>
          );
        }
        render(<TouchEndOpener />);
        const canvas = screen.getByTestId('canvas');
        const now = new Event('now').timeStamp;

        stampedAt(createEvent.touchEnd, canvas, now);
        expect(screen.getByRole('menu')).toBeInTheDocument();
        stampedAt(createEvent.mouseDown, canvas, now + 5);

        expect(mockOnDismiss).not.toHaveBeenCalled();
      });
    });

    describe('when the browser supports pointer events', () => {
      const hadPointerEvent = 'PointerEvent' in window;
      const originalPointerEvent = (window as { PointerEvent?: unknown }).PointerEvent;

      beforeEach(() => {
        (window as { PointerEvent?: unknown }).PointerEvent = class extends MouseEvent {};
      });

      afterEach(() => {
        if (hadPointerEvent) {
          (window as { PointerEvent?: unknown }).PointerEvent = originalPointerEvent;
        } else {
          delete (window as { PointerEvent?: unknown }).PointerEvent;
        }
      });

      it('dismisses on pointerdown and ignores mousedown / touchstart, which always follow one', () => {
        renderWithOutside();
        const outside = screen.getByTestId('outside');

        fireEvent.mouseDown(outside);
        fireEvent.touchStart(outside);
        expect(mockOnDismiss).not.toHaveBeenCalled();

        fireEvent.pointerDown(outside, { pointerType: 'touch' });
        expect(mockOnDismiss).toHaveBeenCalledTimes(1);
      });

      it('is not closed by the compatibility mousedown a browser sends after the touchend that opened it', () => {
        function TouchEndOpener() {
          const [open, setOpen] = React.useState(false);
          return (
            <div>
              <div data-testid="canvas" onTouchEnd={() => setOpen(true)}>Canvas</div>
              {open && (
                <ContextMenu
                  x={10}
                  y={10}
                  options={defaultOptions}
                  onDismiss={() => {
                    mockOnDismiss();
                    setOpen(false);
                  }}
                />
              )}
            </div>
          );
        }
        render(<TouchEndOpener />);
        const canvas = screen.getByTestId('canvas');

        // Long-press on the canvas: the menu opens on touchend, then the
        // browser may emulate mouse events for the touch, stamped later.
        fireEvent.pointerDown(canvas, { pointerType: 'touch' });
        fireEvent.touchStart(canvas);
        fireEvent.touchEnd(canvas);
        expect(screen.getByRole('menu')).toBeInTheDocument();

        fireEvent.mouseDown(canvas);
        fireEvent.mouseUp(canvas);
        fireEvent.click(canvas);

        expect(mockOnDismiss).not.toHaveBeenCalled();
        expect(screen.getByRole('menu')).toBeInTheDocument();
      });
    });

    describe('the event that opened the menu', () => {
      // A trigger that opens the menu from a press or click, like the callers do
      // (right-click, long-press timer, row ⋯ button, look board canvas).
      function Harness({ openOn }: { openOn: 'pointerdown' | 'click' | 'contextmenu' }) {
        const [open, setOpen] = React.useState(false);
        const openMenu = () => setOpen(true);
        return (
          <div>
            <button
              type="button"
              onPointerDown={openOn === 'pointerdown' ? openMenu : undefined}
              onClick={openOn === 'click' ? openMenu : undefined}
              onContextMenu={openOn === 'contextmenu' ? (e) => { e.preventDefault(); openMenu(); } : undefined}
            >
              Trigger
            </button>
            {open && (
              <ContextMenu
                x={10}
                y={10}
                options={defaultOptions}
                onDismiss={() => {
                  mockOnDismiss();
                  setOpen(false);
                }}
              />
            )}
          </div>
        );
      }

      // Browsers stamp the events of one press (pointerdown and its mousedown /
      // touchstart) with the time of the press, which is before the menu opened.
      const pressStampedAt = (
        create: (el: Element) => Event,
        el: Element,
        timeStamp: number,
      ) => {
        const event = create(el);
        Object.defineProperty(event, 'timeStamp', { value: timeStamp });
        fireEvent(el, event);
      };

      it('does not close a menu opened by pointerdown when the same press continues', () => {
        render(<Harness openOn="pointerdown" />);
        const trigger = screen.getByRole('button', { name: 'Trigger' });
        const pressedAt = new Event('press').timeStamp - 1;

        pressStampedAt(createEvent.pointerDown, trigger, pressedAt);
        expect(screen.getByRole('menu')).toBeInTheDocument();

        pressStampedAt(createEvent.mouseDown, trigger, pressedAt);
        pressStampedAt(createEvent.touchStart, trigger, pressedAt);

        expect(mockOnDismiss).not.toHaveBeenCalled();
        expect(screen.getByRole('menu')).toBeInTheDocument();
      });

      it('does not close a menu opened by a click', () => {
        render(<Harness openOn="click" />);
        const trigger = screen.getByRole('button', { name: 'Trigger' });

        fireEvent.pointerDown(trigger);
        fireEvent.mouseDown(trigger);
        fireEvent.click(trigger);

        expect(screen.getByRole('menu')).toBeInTheDocument();
        expect(mockOnDismiss).not.toHaveBeenCalled();
      });

      it('does not close a menu opened by right-click, and the next press outside closes it', () => {
        render(<Harness openOn="contextmenu" />);
        const trigger = screen.getByRole('button', { name: 'Trigger' });

        fireEvent.pointerDown(trigger, { button: 2 });
        fireEvent.mouseDown(trigger, { button: 2 });
        fireEvent.contextMenu(trigger);
        fireEvent.mouseUp(trigger, { button: 2 });

        expect(screen.getByRole('menu')).toBeInTheDocument();
        expect(mockOnDismiss).not.toHaveBeenCalled();

        fireEvent.pointerDown(document.body);

        expect(mockOnDismiss).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
      });
    });

    it('does not dismiss on pointer or touch presses inside the menu', async () => {
      renderWithOutside();
      await nextFrame();

      const item = screen.getByRole('menuitem', { name: 'Option 1' });
      fireEvent.pointerDown(item, { pointerType: 'touch' });
      fireEvent.touchStart(item);
      fireEvent.pointerDown(item, { pointerType: 'touch' });
      fireEvent.touchStart(item);

      expect(mockOnDismiss).not.toHaveBeenCalled();
    });

    it('stays open by default when something behind it scrolls (e.g. a cue list auto-scrolling to the live cue)', async () => {
      renderWithOutside();
      await nextFrame();

      fireEvent.scroll(screen.getByTestId('outside'));
      fireEvent.scroll(document);

      expect(mockOnDismiss).not.toHaveBeenCalled();
      expect(screen.getByRole('menu')).toBeInTheDocument();
    });

    it('dismisses when a scroll container behind the menu scrolls', async () => {
      renderWithOutside({ dismissOnScroll: true });
      await nextFrame();

      fireEvent.scroll(screen.getByTestId('outside'));

      expect(mockOnDismiss).toHaveBeenCalledTimes(1);
    });

    it('dismisses when the page scrolls', async () => {
      renderWithOutside({ dismissOnScroll: true });
      await nextFrame();

      fireEvent.scroll(document);

      expect(mockOnDismiss).toHaveBeenCalledTimes(1);
    });

    it('ignores scrolling inside the menu itself', async () => {
      renderWithOutside({ dismissOnScroll: true });
      await nextFrame();

      fireEvent.scroll(screen.getByRole('menu'));

      expect(mockOnDismiss).not.toHaveBeenCalled();
    });

    it('stays open when only the viewport height changes (mobile URL bar / keyboard)', async () => {
      renderWithOutside();
      await nextFrame();

      setHeight(window.innerHeight - 56);
      fireEvent(window, new Event('resize'));

      expect(mockOnDismiss).not.toHaveBeenCalled();
      expect(screen.getByRole('menu')).toBeInTheDocument();
    });

    it('re-clamps to the new viewport height on a height-only resize', async () => {
      setWidth(400);
      setHeight(700);
      const rectSpy = jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        x: 0, y: 0, top: 0, left: 0, right: 160, bottom: 120, width: 160, height: 120,
        toJSON: () => ({}),
      } as DOMRect);
      try {
        renderWithOutside({ y: 650 });
        await nextFrame();
        const menu = screen.getByRole('menu');
        // Opened near the bottom: clamped to 700 - 120 - 10.
        expect(menu.style.top).toBe('570px');

        // The mobile URL bar reappears: the menu moves up to stay reachable.
        setHeight(644);
        fireEvent(window, new Event('resize'));
        expect(menu.style.top).toBe('514px');

        // It collapses again: back to the clamp for the full height.
        setHeight(700);
        fireEvent(window, new Event('resize'));
        expect(menu.style.top).toBe('570px');
        expect(mockOnDismiss).not.toHaveBeenCalled();
      } finally {
        rectSpy.mockRestore();
      }
    });

    it('dismisses when the viewport width changes', async () => {
      renderWithOutside();
      await nextFrame();

      setWidth(window.innerWidth + 100);
      fireEvent(window, new Event('resize'));

      expect(mockOnDismiss).toHaveBeenCalledTimes(1);
    });

    it('dismisses on orientationchange even before the width changes', async () => {
      renderWithOutside();
      await nextFrame();

      fireEvent(window, new Event('orientationchange'));

      expect(mockOnDismiss).toHaveBeenCalledTimes(1);
    });

    it('stops listening for scroll and resize after unmounting', async () => {
      const { unmount } = renderWithOutside({ dismissOnScroll: true });
      await nextFrame();
      unmount();

      fireEvent.scroll(document);
      setWidth(window.innerWidth + 100);
      fireEvent(window, new Event('resize'));

      expect(mockOnDismiss).not.toHaveBeenCalled();
    });

    it('stops listening for orientationchange after unmounting', async () => {
      const { unmount } = renderWithOutside();
      await nextFrame();
      unmount();

      fireEvent(window, new Event('orientationchange'));

      expect(mockOnDismiss).not.toHaveBeenCalled();
    });

    it('compares widths against the width when this menu opened', async () => {
      setWidth(1024);
      const { rerender } = render(
        <ContextMenu x={100} y={100} options={defaultOptions} onDismiss={mockOnDismiss} />,
      );
      await nextFrame();

      // New coordinates open a new menu instance, so the baseline resets to 800.
      setWidth(800);
      rerender(<ContextMenu x={120} y={130} options={defaultOptions} onDismiss={mockOnDismiss} />);

      setHeight(window.innerHeight - 56);
      fireEvent(window, new Event('resize'));
      expect(mockOnDismiss).not.toHaveBeenCalled();

      setWidth(700);
      fireEvent(window, new Event('resize'));
      expect(mockOnDismiss).toHaveBeenCalledTimes(1);
    });

    it('does not scroll the page when moving focus into the menu', () => {
      const focusSpy = jest.spyOn(HTMLElement.prototype, 'focus');
      render(<ContextMenu x={0} y={0} options={defaultOptions} onDismiss={mockOnDismiss} autoFocus />);

      expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });
    });

    it('renders no backdrop by default', () => {
      renderWithOutside();
      expect(screen.queryByTestId('context-menu-backdrop')).not.toBeInTheDocument();
    });

    describe('with backdrop', () => {
      it('dismisses on the first tap on the backdrop', async () => {
        renderWithOutside({ backdrop: true });
        await nextFrame();

        fireEvent.click(screen.getByTestId('context-menu-backdrop'));

        expect(mockOnDismiss).toHaveBeenCalledTimes(1);
      });

      it('does not dismiss on presses on the backdrop, so the tap cannot fall through to what is underneath', async () => {
        renderWithOutside({ backdrop: true });
        await nextFrame();

        const backdrop = screen.getByTestId('context-menu-backdrop');
        for (let i = 0; i < 2; i++) {
          fireEvent.pointerDown(backdrop, { pointerType: 'touch' });
          fireEvent.touchStart(backdrop);
          fireEvent.mouseDown(backdrop);
        }

        expect(mockOnDismiss).not.toHaveBeenCalled();
        expect(screen.getByRole('menu')).toBeInTheDocument();
      });

      it('keeps clicks on the backdrop from reaching ancestors', async () => {
        const ancestorClick = jest.fn();
        render(
          <div onClick={ancestorClick}>
            <ContextMenu x={100} y={100} options={defaultOptions} onDismiss={mockOnDismiss} backdrop />
          </div>,
        );
        await nextFrame();

        fireEvent.click(screen.getByTestId('context-menu-backdrop'));

        expect(mockOnDismiss).toHaveBeenCalledTimes(1);
        expect(ancestorClick).not.toHaveBeenCalled();
      });

      it('still runs and dismisses on menu item taps', async () => {
        const onClick = jest.fn();
        renderWithOutside({ backdrop: true, options: [{ label: 'Go', onClick }] });
        await nextFrame();

        fireEvent.click(screen.getByRole('menuitem', { name: 'Go' }));

        expect(onClick).toHaveBeenCalledTimes(1);
        expect(mockOnDismiss).toHaveBeenCalledTimes(1);
      });
    });
  });
});
