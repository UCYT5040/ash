<script lang="ts">
	import { onMount } from 'svelte';

	type Phrase = readonly [
		readonly [string, string],
		readonly [string, string],
		readonly [string, string]
	];

	const DEFAULT_PHRASE: Phrase = [
		['A', 'utomated '],
		['S', 'ubmission '],
		['H', 'elper']
	];

	const ARI_PHRASE: Phrase = [
		['A', 'ri '],
		['S', 'ucks? '],
		['H', 'andled.']
	];

	const LOGICAL_WIDTH = 440;
	const LOGICAL_HEIGHT = 72;
	const FONT_SIZE = '28px';
	const FONT_WEIGHT = '600';
	const FALLBACK_FONT_FAMILY = 'ui-sans-serif, system-ui, -apple-system, sans-serif';
	const ANIM_DURATION_MS = 320;
	const INITIAL_PEEK_HOLD_MS = 900;

	let canvas: HTMLCanvasElement;
	let ctx: CanvasRenderingContext2D | null = null;

	let hovered = false;
	let activePhrase: Phrase = ARI_PHRASE;
	let targetPhrase: Phrase = DEFAULT_PHRASE;
	// 0 = fully squished to "ASH", 1 = fully expanded to activePhrase
	let expand = 1;
	let phase: 'idle' | 'holding' | 'squishing' | 'expanding' = 'holding';

	let rafId: number | null = null;
	let holdTimer: ReturnType<typeof setTimeout> | null = null;
	let lastFrame: number | null = null;

	function easeInOutCubic(t: number): number {
		return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
	}

	function drawFrame() {
		if (!ctx) return;

		const dpr = Math.min(window.devicePixelRatio || 1, 2);
		const targetW = Math.round(LOGICAL_WIDTH * dpr);
		const targetH = Math.round(LOGICAL_HEIGHT * dpr);
		if (canvas.width !== targetW || canvas.height !== targetH) {
			canvas.width = targetW;
			canvas.height = targetH;
		}

		const computed = getComputedStyle(canvas);
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.clearRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
		ctx.font = `${FONT_WEIGHT} ${FONT_SIZE} ${computed.fontFamily || FALLBACK_FONT_FAMILY}`;
		ctx.fillStyle = computed.color || 'white';
		ctx.textBaseline = 'middle';

		const midY = LOGICAL_HEIGHT / 2;
		const eased = easeInOutCubic(Math.max(0, Math.min(1, expand)));

		let x = 2;
		for (const [initial, suffix] of activePhrase) {
			ctx.fillText(initial, x, midY);
			x += ctx.measureText(initial).width;

			const suffixWidth = ctx.measureText(suffix).width;
			if (eased > 0.005) {
				ctx.save();
				ctx.translate(x, midY);
				ctx.scale(eased, 1);
				ctx.fillText(suffix, 0, 0);
				ctx.restore();
				x += suffixWidth * eased;
			}
		}
	}

	function cancelHold() {
		if (holdTimer !== null) {
			clearTimeout(holdTimer);
			holdTimer = null;
		}
	}

	function startLoop() {
		if (rafId !== null) return;
		lastFrame = performance.now();
		rafId = requestAnimationFrame(tick);
	}

	function tick(now: number) {
		const dtMs = lastFrame === null ? 0 : Math.min(now - lastFrame, 64);
		lastFrame = now;
		const step = dtMs / ANIM_DURATION_MS;

		if (phase === 'squishing') {
			expand = Math.max(0, expand - step);
			if (expand === 0) {
				activePhrase = targetPhrase;
				phase = 'expanding';
			}
		} else if (phase === 'expanding') {
			expand = Math.min(1, expand + step);
			if (expand === 1) {
				phase = 'idle';
			}
		}

		drawFrame();

		if (phase === 'squishing' || phase === 'expanding') {
			rafId = requestAnimationFrame(tick);
		} else {
			rafId = null;
			lastFrame = null;
		}
	}

	function transitionTo(next: Phrase) {
		cancelHold();
		targetPhrase = next;

		if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
			activePhrase = next;
			expand = 1;
			phase = 'idle';
			drawFrame();
			return;
		}

		if (activePhrase === next && phase === 'idle' && expand === 1) {
			return;
		}
		if (activePhrase === next && expand < 1) {
			phase = 'expanding';
		} else {
			phase = 'squishing';
		}
		startLoop();
	}

	function handleEnter() {
		hovered = true;
		transitionTo(ARI_PHRASE);
	}

	function handleLeave() {
		hovered = false;
		transitionTo(DEFAULT_PHRASE);
	}

	onMount(() => {
		ctx = canvas.getContext('2d');
		if (!ctx) return;

		if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
			activePhrase = DEFAULT_PHRASE;
			expand = 1;
			phase = 'idle';
			drawFrame();
			return;
		}

		activePhrase = ARI_PHRASE;
		expand = 1;
		phase = 'holding';
		drawFrame();

		// Redraw once any page webfonts finish loading so metrics stay accurate.
		let disposed = false;
		void document.fonts?.ready.then(() => {
			if (!disposed) drawFrame();
		});

		holdTimer = setTimeout(() => {
			holdTimer = null;
			if (!hovered) {
				transitionTo(DEFAULT_PHRASE);
			}
		}, INITIAL_PEEK_HOLD_MS);

		return () => {
			disposed = true;
			cancelHold();
			if (rafId !== null) {
				cancelAnimationFrame(rafId);
				rafId = null;
			}
		};
	});
</script>

<span
	class="ash-logo"
	role="img"
	aria-label="ASH — Automated Submission Helper"
	onpointerenter={handleEnter}
	onpointerleave={handleLeave}
>
	<canvas width={LOGICAL_WIDTH} height={LOGICAL_HEIGHT} bind:this={canvas} aria-hidden="true"
	></canvas>
</span>

<style>
	.ash-logo {
		display: inline-block;
		width: 100%;
		max-width: 24rem;
		cursor: default;
		padding: 1rem;
	}

	canvas {
		display: block;
		width: 100%;
		aspect-ratio: 440 / 72;
	}
</style>
