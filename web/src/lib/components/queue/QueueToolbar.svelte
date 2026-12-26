<script lang="ts">
	import { Search, X } from '@lucide/svelte';
	import type {
		QueueFacetFilter,
		QueueSortOption,
		QueueTabCounts,
		QueueViewTab
	} from '#lib/queue';

	interface ProgramOption {
		id: string;
		name: string;
	}

	interface Props {
		view: QueueViewTab;
		counts: QueueTabCounts;
		search: string;
		program: string;
		programOptions: ProgramOption[];
		facet: QueueFacetFilter;
		sort: QueueSortOption;
		hideOthersHolds: boolean;
		onViewChange: (next: QueueViewTab) => void;
		onSearchChange: (next: string) => void;
		onProgramChange: (next: string) => void;
		onFacetChange: (next: QueueFacetFilter) => void;
		onSortChange: (next: QueueSortOption) => void;
		onHideOthersHoldsChange: (next: boolean) => void;
	}

	let {
		view,
		counts,
		search,
		program,
		programOptions,
		facet,
		sort,
		hideOthersHolds,
		onViewChange,
		onSearchChange,
		onProgramChange,
		onFacetChange,
		onSortChange,
		onHideOthersHoldsChange
	}: Props = $props();

	const tabs: ReadonlyArray<{ id: QueueViewTab; label: string }> = [
		{ id: 'my-holds', label: 'My Ari Holds' },
		{ id: 'my-triage', label: 'My Triage' },
		{ id: 'ready', label: 'Ready' },
		{ id: 'untriaged', label: 'Untriaged' },
		{ id: 'all', label: 'All' }
	];
</script>

<div class="space-y-3">
	<div class="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Queue views">
		{#each tabs as tab (tab.id)}
			{@const active = view === tab.id}
			<button
				type="button"
				role="tab"
				aria-selected={active}
				class="btn btn-sm gap-2 rounded-full {active
					? 'preset-filled-primary-500'
					: 'preset-tonal-surface'}"
				onclick={() => onViewChange(tab.id)}
			>
				<span>{tab.label}</span>
				<span
					class="rounded-full px-1.5 py-0.5 text-[11px] leading-none {active
						? 'bg-white/20 text-white'
						: 'bg-surface-300-700/60 text-surface-700-300'}"
				>
					{counts[tab.id]}
				</span>
			</button>
		{/each}
	</div>

	<div class="flex flex-wrap items-center gap-2.5">
		<div class="relative min-w-[14rem] flex-1">
			<Search class="text-surface-500 pointer-events-none absolute top-2.5 left-3 h-4 w-4" />
			<input
				type="search"
				class="input h-9 pr-8 pl-9 text-sm"
				placeholder="Search title, author, Slack ID, or ID..."
				value={search}
				oninput={(e) => onSearchChange((e.currentTarget as HTMLInputElement).value)}
			/>
			{#if search}
				<button
					type="button"
					class="text-surface-500 hover:text-surface-800-200 absolute top-2 right-2 p-0.5"
					onclick={() => onSearchChange('')}
					aria-label="Clear search"
				>
					<X class="h-4 w-4" />
				</button>
			{/if}
		</div>

		<select
			class="select h-9 w-auto min-w-[10rem] text-sm"
			aria-label="Filter by program"
			value={program}
			onchange={(e) => onProgramChange((e.currentTarget as HTMLSelectElement).value)}
		>
			<option value="all">All programs</option>
			{#each programOptions as opt (opt.id)}
				<option value={opt.id}>{opt.name}</option>
			{/each}
		</select>

		<select
			class="select h-9 w-auto min-w-[9.5rem] text-sm"
			aria-label="Filter by track or status"
			value={facet}
			onchange={(e) =>
				onFacetChange((e.currentTarget as HTMLSelectElement).value as QueueFacetFilter)}
		>
			<option value="all">All tracks & statuses</option>
			<option value="blocker-fail">Static blocker fail</option>
			<option value="static-fail">Any static fail</option>
			<option value="checked-only">Checked (no recommendation)</option>
			<option value="software">Software</option>
			<option value="hardware">Hardware</option>
			<option value="priority">Priority only</option>
			<option value="updates">Updates / Reships</option>
			<option value="approved">Recommend Approve</option>
			<option value="changes">Recommend Changes</option>
			<option value="rejected">Recommend Reject</option>
		</select>

		<select
			class="select h-9 w-auto min-w-[9.5rem] text-sm"
			aria-label="Sort submissions"
			value={sort}
			onchange={(e) =>
				onSortChange((e.currentTarget as HTMLSelectElement).value as QueueSortOption)}
		>
			<option value="triage-ready">Triage ready first</option>
			<option value="oldest">Oldest first</option>
			<option value="hours">Most hours</option>
		</select>

		<label
			class="text-surface-700-300 flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1 text-xs select-none"
		>
			<input
				type="checkbox"
				class="checkbox"
				checked={hideOthersHolds}
				onchange={(e) => onHideOthersHoldsChange((e.currentTarget as HTMLInputElement).checked)}
			/>
			<span>Hide others' holds</span>
		</label>
	</div>
</div>
