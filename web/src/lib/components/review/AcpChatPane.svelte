<script lang="ts">
	import type { AcpAvailableCommand } from '@ash/shared';
	import {
		Bot,
		ChevronDown,
		ChevronUp,
		LoaderCircle,
		RefreshCw,
		Send,
		Sparkles,
		User,
		Wrench
	} from '@lucide/svelte';
	import { tick } from 'svelte';
	import type { AcpSessionWithEntries } from '#lib/daemon-client';

	const XL_CHAR_THRESHOLD = 450;
	const XL_LINE_THRESHOLD = 9;

	interface Props {
		sessions: AcpSessionWithEntries[];
		reviewerNames: Record<string, string>;
		configured: { provider: string; model: string } | null;
		sandboxBackend: string;
		availableCommands: AcpAvailableCommand[];
		probingCommands?: boolean;
		canSend: boolean;
		busy: boolean;
		skippedForDeterministic?: boolean;
		streamingText: string;
		streamingToolActivity: string[];
		streamingStatus: string | null;
		onSendMessage: (message: string, opts?: { fresh?: boolean }) => Promise<boolean> | void;
		onProbeCommands?: () => void;
	}

	let {
		sessions,
		reviewerNames,
		configured,
		sandboxBackend,
		availableCommands,
		probingCommands = false,
		canSend,
		busy,
		skippedForDeterministic = false,
		streamingText,
		streamingToolActivity,
		streamingStatus,
		onSendMessage,
		onProbeCommands
	}: Props = $props();

	let selectedSessionId = $state<string | null>(null);
	let expandedTools = $state<Record<string, boolean>>({});
	let expandedMessages = $state<Record<string, boolean>>({});
	let messageInput = $state('');
	let paletteIndex = $state(0);
	let textareaEl = $state<HTMLTextAreaElement | null>(null);
	let messagesEl = $state<HTMLDivElement | null>(null);
	let stickToBottom = $state(true);

	const activeSession = $derived.by(() => {
		if (sessions.length === 0) return null;
		if (selectedSessionId) {
			const match = sessions.find((s) => s.sessionId === selectedSessionId);
			if (match) return match;
		}
		return sessions[0] ?? null;
	});

	const isLatest = $derived(
		!activeSession || (sessions[0] && activeSession.sessionId === sessions[0].sessionId)
	);

	const messageCount = $derived(
		(activeSession?.entries ?? []).filter((e) => e.kind === 'user' || e.kind === 'assistant')
			.length
	);
	const toolCount = $derived(
		(activeSession?.entries ?? []).filter((e) => e.kind === 'tool_call' || e.kind === 'tool_result')
			.length
	);

	const showCommandMenu = $derived(
		messageInput.startsWith('/') && !messageInput.includes('\n') && !messageInput.includes(' ')
	);
	const matchingCommands = $derived.by(() => {
		if (!showCommandMenu) return [];
		const q = messageInput.trim().toLowerCase();
		return availableCommands.filter((c) => `/${c.name.toLowerCase()}`.startsWith(q));
	});

	$effect(() => {
		if (paletteIndex >= matchingCommands.length) {
			paletteIndex = 0;
		}
	});

	function scrollToBottom() {
		if (!messagesEl) return;
		messagesEl.scrollTop = messagesEl.scrollHeight;
	}

	function handleMessagesScroll() {
		if (!messagesEl) return;
		const distanceFromBottom =
			messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight;
		stickToBottom = distanceFromBottom < 64;
	}

	// Always jump to bottom when switching sessions (or on initial session load).
	$effect(() => {
		void activeSession?.sessionId;
		stickToBottom = true;
		void tick().then(scrollToBottom);
	});

	// Stay pinned to bottom when new messages or streaming chunks arrive (unless user scrolled up).
	$effect(() => {
		void activeSession?.entries.length;
		void streamingText;
		void streamingToolActivity.length;
		void busy;
		if (!stickToBottom) return;
		void tick().then(scrollToBottom);
	});

	function isLargeMessage(text: string): boolean {
		return text.length > XL_CHAR_THRESHOLD || text.split('\n').length > XL_LINE_THRESHOLD;
	}

	function countLines(text: string): number {
		return text.split('\n').length;
	}

	function toggleMessage(key: string) {
		expandedMessages = { ...expandedMessages, [key]: !expandedMessages[key] };
	}

	function toggleTool(key: string) {
		expandedTools = { ...expandedTools, [key]: !expandedTools[key] };
	}

	function selectSlashCommand(cmd: AcpAvailableCommand) {
		if (cmd.input?.hint) {
			messageInput = `/${cmd.name} `;
			void tick().then(() => textareaEl?.focus());
			return;
		}
		if (!canSend || busy) return;
		messageInput = '';
		paletteIndex = 0;
		stickToBottom = true;
		onSendMessage(`/${cmd.name}`);
	}

	async function handleSubmit() {
		if (!canSend || busy || !messageInput.trim()) return;
		const text = messageInput.trim();
		messageInput = '';
		paletteIndex = 0;
		stickToBottom = true;
		try {
			const ok = await onSendMessage(text);
			if (ok === false && !messageInput) {
				messageInput = text;
			}
		} catch {
			if (!messageInput) {
				messageInput = text;
			}
		}
	}

	function handleKeydown(e: KeyboardEvent) {
		if (showCommandMenu && matchingCommands.length > 0) {
			if (e.key === 'ArrowDown') {
				e.preventDefault();
				paletteIndex = (paletteIndex + 1) % matchingCommands.length;
				return;
			}
			if (e.key === 'ArrowUp') {
				e.preventDefault();
				paletteIndex = (paletteIndex - 1 + matchingCommands.length) % matchingCommands.length;
				return;
			}
			if (e.key === 'Tab') {
				e.preventDefault();
				const picked = matchingCommands[paletteIndex] ?? matchingCommands[0];
				if (picked) messageInput = `/${picked.name} `;
				return;
			}
			if (e.key === 'Enter' && !e.shiftKey) {
				e.preventDefault();
				const picked = matchingCommands[paletteIndex] ?? matchingCommands[0];
				if (picked) selectSlashCommand(picked);
				return;
			}
		}

		if (e.key === 'Enter' && !e.shiftKey) {
			e.preventDefault();
			handleSubmit();
		}
	}

	function ownerLabel(id: string): string {
		return reviewerNames[id] ?? id;
	}
</script>

<div class="card border-surface-200-800 bg-surface-100-900/60 flex h-full min-h-0 flex-col overflow-hidden border shadow-sm">
	<!-- Telemetry & Session Switcher Header -->
	<div class="border-surface-200-800 shrink-0 space-y-2 border-b px-4 py-3">
		<div class="flex flex-wrap items-center justify-between gap-2">
			<div class="flex flex-wrap items-center gap-2">
				<Bot class="h-4 w-4 text-primary-500" />
				<span class="text-sm font-semibold">Agent Session</span>
				{#if configured}
					<span class="badge preset-tonal-surface font-mono text-[10px]">
						{configured.provider} / {configured.model}
					</span>
				{/if}
				<span class="badge preset-tonal-surface text-[10px]">sandbox: {sandboxBackend}</span>
			</div>

			<div class="text-surface-500 flex items-center gap-3 text-[11px]">
				<span>{messageCount} msg{messageCount === 1 ? '' : 's'}</span>
				<span>{toolCount} tool call{toolCount === 1 ? '' : 's'}</span>
				{#if availableCommands.length > 0}
					<span>{availableCommands.length} cmd{availableCommands.length === 1 ? '' : 's'}</span>
				{/if}
				{#if canSend && onProbeCommands}
					<button
						type="button"
						class="hover:text-surface-900-100 inline-flex items-center gap-1 transition-colors disabled:opacity-50"
						onclick={onProbeCommands}
						disabled={probingCommands || busy}
						title="Refresh slash commands from the ACP agent"
					>
						<RefreshCw class="h-3 w-3 {probingCommands ? 'animate-spin' : ''}" />
						<span>Commands</span>
					</button>
				{/if}
			</div>
		</div>

		{#if sessions.length > 0}
			<div class="flex flex-wrap items-center gap-1.5">
				{#each sessions as sess, idx (sess.sessionId)}
					{@const active = activeSession?.sessionId === sess.sessionId}
					{@const isMigrated = Boolean(sess.handedOffFromSessionId)}
					<button
						type="button"
						class="btn btn-sm h-6 gap-1.5 rounded-full px-2.5 text-[11px] {active
							? 'preset-filled-primary-500'
							: 'preset-tonal-surface'}"
						onclick={() => (selectedSessionId = sess.sessionId)}
						title="Session {sess.sessionId} · Owner: {ownerLabel(sess.ownerReviewerId)}"
					>
						<span>{idx === 0 ? 'Current' : `Previous ${sessions.length - idx}`}</span>
						{#if isMigrated}
							<span class="opacity-80">· Migrated</span>
						{/if}
						<span class="font-mono opacity-75">
							{sess.lastCommitSha ? sess.lastCommitSha.slice(0, 7) : sess.sessionId.slice(0, 6)}
						</span>
					</button>
				{/each}
			</div>
		{/if}
	</div>

	{#if !isLatest && sessions[0]}
		<div
			class="bg-warning-500/10 border-warning-500/30 flex shrink-0 items-center justify-between gap-2 border-b px-4 py-1.5 text-xs"
		>
			<span>
				Viewing an older session owned by {ownerLabel(activeSession!.ownerReviewerId)}.
			</span>
			<button
				type="button"
				class="btn btn-sm preset-tonal-surface h-6 px-2 text-[11px]"
				onclick={() => (selectedSessionId = sessions[0]!.sessionId)}
			>
				Switch to latest
			</button>
		</div>
	{/if}

	<!-- Transcript Stream -->
	<div
		bind:this={messagesEl}
		onscroll={handleMessagesScroll}
		class="min-h-0 flex-1 space-y-3 overflow-y-auto p-4"
	>
		{#if !activeSession || activeSession.entries.length === 0}
			{#if !busy}
				<div class="text-surface-500 flex h-full flex-col items-center justify-center gap-2 py-8 text-center text-sm">
					<Bot class="h-7 w-7 opacity-60" />
					{#if skippedForDeterministic}
						<p class="font-medium">ACP did not run</p>
						<p class="max-w-sm text-xs">
							This submission was deterministically rejected by failed blocking static checks to
							save tokens. Add an optional comment below and click <strong>Run ACP triage</strong>,
							or send a chat message here to inspect it with ACP.
						</p>
					{:else}
						<p>No agent messages yet.</p>
						<p class="max-w-xs text-xs">
							Send a message below, or submit feedback from the panel underneath to start a re-triage.
						</p>
					{/if}
				</div>
			{/if}
		{:else}
			{#each activeSession.entries as entry (`${activeSession.sessionId}-${entry.seq}`)}
				{@const mKey = `${activeSession.sessionId}-${entry.seq}`}
				{#if entry.kind === 'user'}
					{@const large = isLargeMessage(entry.content)}
					{@const expanded = Boolean(expandedMessages[mKey])}
					<div class="flex justify-end">
						<div class="bg-primary-500/15 border-primary-500/30 max-w-[85%] rounded-lg border p-3 text-xs">
							<div class="text-primary-400 mb-1 flex items-center gap-1 text-[10px] font-medium">
								<User class="h-3 w-3" />
								<span>Reviewer</span>
							</div>
							<div
								class={large && !expanded
									? 'max-h-36 overflow-hidden [mask-image:linear-gradient(to_bottom,black_55%,transparent_100%)] [-webkit-mask-image:linear-gradient(to_bottom,black_55%,transparent_100%)]'
									: ''}
							>
								<p class="whitespace-pre-wrap break-words leading-relaxed">{entry.content}</p>
							</div>
							{#if large}
								<button
									type="button"
									class="text-primary-400 hover:text-primary-300 mt-1.5 inline-flex items-center gap-1 text-[11px] font-medium"
									onclick={() => toggleMessage(mKey)}
								>
									{#if expanded}
										<ChevronUp class="h-3 w-3" />
										<span>Show less</span>
									{:else}
										<ChevronDown class="h-3 w-3" />
										<span>Show full message ({countLines(entry.content)} lines)</span>
									{/if}
								</button>
							{/if}
						</div>
					</div>
				{:else if entry.kind === 'assistant'}
					{@const large = isLargeMessage(entry.content)}
					{@const expanded = Boolean(expandedMessages[mKey])}
					<div class="flex justify-start">
						<div class="bg-surface-200-800/50 border-surface-200-800 max-w-[90%] rounded-lg border p-3 text-xs">
							<div class="text-surface-500 mb-1 flex items-center gap-1 text-[10px] font-medium">
								<Bot class="h-3 w-3" />
								<span>Agent</span>
							</div>
							<div
								class={large && !expanded
									? 'max-h-36 overflow-hidden [mask-image:linear-gradient(to_bottom,black_55%,transparent_100%)] [-webkit-mask-image:linear-gradient(to_bottom,black_55%,transparent_100%)]'
									: ''}
							>
								<p class="whitespace-pre-wrap break-words leading-relaxed">{entry.content}</p>
							</div>
							{#if large}
								<button
									type="button"
									class="text-surface-500 hover:text-surface-800-200 mt-1.5 inline-flex items-center gap-1 text-[11px] font-medium"
									onclick={() => toggleMessage(mKey)}
								>
									{#if expanded}
										<ChevronUp class="h-3 w-3" />
										<span>Show less</span>
									{:else}
										<ChevronDown class="h-3 w-3" />
										<span>Show full message ({countLines(entry.content)} lines)</span>
									{/if}
								</button>
							{/if}
						</div>
					</div>
				{:else if entry.kind === 'decision'}
					<div class="bg-success-500/10 border-success-500/30 rounded-lg border p-3 text-xs">
						<div class="flex items-center gap-1.5 font-semibold">
							<Sparkles class="text-success-500 h-3.5 w-3.5" />
							<span>Recommendation recorded</span>
						</div>
						<p class="text-surface-700-300 mt-1 whitespace-pre-wrap">{entry.content}</p>
					</div>
				{:else if entry.kind === 'tool_call' || entry.kind === 'tool_result'}
					{@const isOpen = Boolean(expandedTools[mKey])}
					<div class="border-surface-200-800/70 rounded-md border text-[11px]">
						<button
							type="button"
							class="text-surface-500 hover:text-surface-800-200 flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left"
							onclick={() => toggleTool(mKey)}
						>
							<span class="flex min-w-0 items-center gap-1.5">
								<Wrench class="h-3 w-3 shrink-0" />
								<span class="truncate font-mono">{entry.kind}</span>
								<span class="truncate opacity-75">{entry.content.slice(0, 90)}</span>
							</span>
							{#if isOpen}
								<ChevronUp class="h-3 w-3 shrink-0" />
							{:else}
								<ChevronDown class="h-3 w-3 shrink-0" />
							{/if}
						</button>
						{#if isOpen}
							<pre class="bg-surface-950 text-surface-100 overflow-x-auto border-t border-surface-800 p-2 font-mono text-[10px] whitespace-pre-wrap">{entry.content}</pre>
						{/if}
					</div>
				{:else}
					<div class="text-surface-500 flex items-center gap-2 py-1 text-[10px]">
						<span class="bg-surface-200-800 h-px flex-1"></span>
						<span class="max-w-[80%] truncate">{entry.content}</span>
						<span class="bg-surface-200-800 h-px flex-1"></span>
					</div>
				{/if}
			{/each}
		{/if}

		{#if busy}
			<div class="bg-primary-500/10 border-primary-500/30 space-y-2 rounded-lg border p-3 text-xs">
				<div class="flex items-center gap-2 font-medium">
					<LoaderCircle class="h-3.5 w-3.5 animate-spin text-primary-500" />
					<span>{streamingStatus ?? 'Agent is working...'}</span>
				</div>
				{#if streamingToolActivity.length > 0}
					<div class="text-surface-500 space-y-0.5 font-mono text-[10px]">
						{#each streamingToolActivity.slice(-4) as line, i (i)}
							<div class="truncate">• {line}</div>
						{/each}
					</div>
				{/if}
				{#if streamingText}
					<p class="whitespace-pre-wrap break-words leading-relaxed">{streamingText}</p>
				{/if}
			</div>
		{/if}
	</div>

	<!-- ACP Slash Command Palette & Composer -->
	<div class="border-surface-200-800 relative shrink-0 border-t p-3">
		{#if showCommandMenu}
			<div
				class="card border-surface-200-800 bg-surface-100-900 absolute right-3 bottom-full left-3 z-20 mb-2 max-h-56 overflow-y-auto border shadow-xl"
			>
				{#if availableCommands.length === 0}
					<div class="flex items-center justify-between gap-3 px-3 py-2 text-xs">
						<span class="text-surface-500">
							No slash commands advertised by this ACP agent yet.
						</span>
						{#if canSend && onProbeCommands}
							<button
								type="button"
								class="btn btn-sm preset-tonal-surface h-6 gap-1 px-2 text-[11px]"
								onclick={onProbeCommands}
								disabled={probingCommands || busy}
							>
								<RefreshCw class="h-3 w-3 {probingCommands ? 'animate-spin' : ''}" />
								<span>Refresh</span>
							</button>
						{/if}
					</div>
				{:else if matchingCommands.length === 0}
					<div class="text-surface-500 px-3 py-2 text-xs">
						No matching ACP slash commands.
					</div>
				{:else}
					{#each matchingCommands as cmd, idx (cmd.name)}
						<button
							type="button"
							class="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-xs transition-colors {idx ===
							paletteIndex
								? 'preset-filled-primary-500'
								: 'hover:bg-surface-200-800/60'}"
							onclick={() => selectSlashCommand(cmd)}
						>
							<span class="flex min-w-0 items-center gap-1.5">
								<span class="font-mono font-semibold">/{cmd.name}</span>
								{#if cmd.input?.hint}
									<span class="truncate font-mono text-[10px] opacity-70">{cmd.input.hint}</span>
								{/if}
							</span>
							<span class="truncate opacity-80">{cmd.description}</span>
						</button>
					{/each}
				{/if}
			</div>
		{/if}

		<div
			class="border-surface-300-700 bg-surface-50-950/60 focus-within:border-primary-500 flex items-end gap-2 rounded-xl border p-1.5 pl-3 transition-colors"
		>
			<textarea
				bind:this={textareaEl}
				rows="2"
				class="min-h-9 flex-1 resize-none border-0 bg-transparent py-1.5 text-sm outline-none placeholder:text-surface-500 focus:ring-0"
				placeholder={canSend
					? 'Message the agent or type / for ACP commands... (Enter to send)'
					: 'Connect your local daemon to message the agent'}
				bind:value={messageInput}
				onkeydown={handleKeydown}
				disabled={!canSend}
			></textarea>
			<button
				type="button"
				class="btn-icon preset-filled-primary-500 h-9 w-9 shrink-0 rounded-full"
				aria-label="Send message"
				title="Send message (Enter)"
				disabled={!canSend || busy || !messageInput.trim()}
				onclick={() => void handleSubmit()}
			>
				{#if busy}
					<LoaderCircle class="h-4 w-4 animate-spin" />
				{:else}
					<Send class="h-4 w-4" />
				{/if}
			</button>
		</div>
	</div>
</div>
