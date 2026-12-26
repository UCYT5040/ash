<script lang="ts">
	import {
		getAriPrefilledDeflationReason,
		hasAriAutomaticDeflation,
		type AriDecisionDraft,
		type AriProject,
		type HumanReview,
		type Recommendation,
		type RecommendationDecision
	} from '@ash/shared';
	import {
		Bot,
		CheckCheck,
		CheckCircle2,
		Copy,
		ExternalLink,
		LoaderCircle,
		RotateCcw,
		Save,
		Send,
		ShieldAlert,
		Undo2,
		XCircle,
		AlertTriangle
	} from '@lucide/svelte';
	import { enhance } from '$app/forms';
	import { beforeNavigate, goto, invalidateAll } from '$app/navigation';
	import OptionCard from '#lib/components/OptionCard.svelte';
	import StageCard from '#lib/components/daemon/StageCard.svelte';
	import { isAriProjectDecided, isReviewSentForLatest } from '#lib/queue';
	import { toaster } from '#lib/toaster';

	interface Props {
		project: AriProject | null;
		recommendation: Recommendation | null;
		humanReview: HumanReview | null;
		ariUrl: string;
		programSlug?: string;
		projectId?: string;
		reviewerId?: string;
		saveActionUrl?: string;
		daemonConnected?: boolean;
		onDraftSaved?: (saved: HumanReview) => void;
		onSendToAri?: (draft: AriDecisionDraft) => Promise<{ ok: true; ariUrl: string }>;
	}

	let {
		project,
		recommendation,
		humanReview,
		ariUrl,
		programSlug = '',
		projectId = '',
		reviewerId = '',
		saveActionUrl = '?/saveDraft',
		daemonConnected = false,
		onDraftSaved,
		onSendToAri
	}: Props = $props();

	function pickInitialDecision(): RecommendationDecision {
		if (humanReview?.finalDecision) return humanReview.finalDecision;
		if (recommendation?.decision) return recommendation.decision;
		return 'approved';
	}

	function pickInitialNote(): string {
		if (humanReview?.editedDraft?.note !== undefined) {
			if (humanReview.editedDraft.note.trim() || !recommendation?.draftNote) {
				return humanReview.editedDraft.note;
			}
		}
		if (project?.draft?.note !== undefined) {
			if (project.draft.note.trim() || !recommendation?.draftNote) {
				return project.draft.note;
			}
		}
		if (recommendation?.draftNote !== undefined) return recommendation.draftNote;
		return '';
	}

	function pickInitialAudit(): string {
		if (humanReview?.editedDraft?.audit !== undefined) {
			if (humanReview.editedDraft.audit.trim() || !recommendation?.internalNote) {
				return humanReview.editedDraft.audit;
			}
		}
		if (project?.draft?.audit !== undefined) {
			if (project.draft.audit.trim() || !recommendation?.internalNote) {
				return project.draft.audit;
			}
		}
		if (recommendation?.internalNote !== undefined) return recommendation.internalNote;
		return '';
	}

	function pickInitialFeatures(): string {
		if (humanReview?.editedDraft?.technicalFeatures !== undefined) {
			if (
				humanReview.editedDraft.technicalFeatures.trim() ||
				!recommendation?.technicalFeatures
			) {
				return humanReview.editedDraft.technicalFeatures;
			}
		}
		if (project?.draft?.technicalFeatures !== undefined) {
			if (project.draft.technicalFeatures.trim() || !recommendation?.technicalFeatures) {
				return project.draft.technicalFeatures;
			}
		}
		if (recommendation?.technicalFeatures !== undefined) return recommendation.technicalFeatures;
		return '';
	}

	function pickInitialChecks(): boolean[] {
		if (humanReview?.editedDraft?.checks) return [...humanReview.editedDraft.checks];
		const ariChecks = project?.draft?.checks;
		const recChecks = recommendation?.checks;
		if (ariChecks && (ariChecks.some(Boolean) || !recChecks?.some(Boolean))) {
			return [...ariChecks];
		}
		return recChecks ? [...recChecks] : [];
	}

	function pickInitialDeflateSecondsRaw(): number | null {
		return (
			humanReview?.editedDraft?.deflateSeconds ??
			project?.draft?.deflateSeconds ??
			recommendation?.deflateSeconds ??
			null
		);
	}

	function pickInitialDeflateHours(): string {
		const secs = pickInitialDeflateSecondsRaw();
		if (secs === null || secs === undefined) return '';
		return String(Math.round((secs / 3600) * 100) / 100);
	}

	function pickInitialDeflationReason(): string {
		if (humanReview?.editedDraft?.deflationReason !== undefined) {
			return humanReview.editedDraft.deflationReason;
		}
		if (project?.draft?.deflationReason !== undefined) {
			if (project.draft.deflationReason.trim() || !recommendation?.deflationReason) {
				return project.draft.deflationReason;
			}
		}
		if (recommendation?.deflationReason) return recommendation.deflationReason;
		return project ? getAriPrefilledDeflationReason(project) : '';
	}

	let decision = $state<RecommendationDecision>(pickInitialDecision());
	let note = $state(pickInitialNote());
	let audit = $state(pickInitialAudit());
	let technicalFeatures = $state(pickInitialFeatures());
	let deflateHours = $state<string | number | null>(pickInitialDeflateHours());
	let initialDeflateSeconds = $state<number | null>(pickInitialDeflateSecondsRaw());
	let deflateTouched = $state(false);
	let deflationReason = $state(pickInitialDeflationReason());
	let checklistState = $state<boolean[]>(pickInitialChecks());
	let saving = $state(false);
	let sendingToAri = $state(false);
	let markingSubmitted = $state(false);
	let reopening = $state(false);
	let dirty = $state(false);

	const isMarkedSubmitted = $derived(isReviewSentForLatest(humanReview, recommendation));
	const isAriDecided = $derived(Boolean(project && isAriProjectDecided(project)));
	let hasUnappliedUpdate = $state(false);
	let formEl = $state<HTMLFormElement | null>(null);
	let saveMessage = $state<string | null>(null);

	function computeSourceSignature(): string {
		const draftSig = project?.draft ? JSON.stringify(project.draft) : '';
		return `${humanReview?.updatedAt ?? ''}|${recommendation?.recommendationId ?? ''}|${draftSig}`;
	}

	let lastSyncedSignature = computeSourceSignature();

	function syncFromProps() {
		decision = pickInitialDecision();
		note = pickInitialNote();
		audit = pickInitialAudit();
		technicalFeatures = pickInitialFeatures();
		deflateHours = pickInitialDeflateHours();
		initialDeflateSeconds = pickInitialDeflateSecondsRaw();
		deflateTouched = false;
		deflationReason = pickInitialDeflationReason();
		checklistState = pickInitialChecks();
		dirty = false;
		hasUnappliedUpdate = false;
		lastSyncedSignature = computeSourceSignature();
	}

	$effect(() => {
		const sig = computeSourceSignature();
		if (sig === lastSyncedSignature) return;
		lastSyncedSignature = sig;
		if (!dirty) {
			decision = pickInitialDecision();
			note = pickInitialNote();
			audit = pickInitialAudit();
			technicalFeatures = pickInitialFeatures();
			deflateHours = pickInitialDeflateHours();
			initialDeflateSeconds = pickInitialDeflateSecondsRaw();
			deflateTouched = false;
			deflationReason = pickInitialDeflationReason();
			checklistState = pickInitialChecks();
			hasUnappliedUpdate = false;
		} else {
			hasUnappliedUpdate = true;
		}
	});

	function parseDeflateHours(val: string | number | null | undefined): number | null {
		if (val === null || val === undefined) return null;
		if (typeof val === 'number') return Number.isFinite(val) && val >= 0 ? val : null;
		const trimmed = String(val).trim();
		if (!trimmed) return null;
		const parsed = Number.parseFloat(trimmed);
		return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
	}

	const deflateSecondsValue = $derived.by(() => {
		if (!deflateTouched) {
			return initialDeflateSeconds !== null ? String(initialDeflateSeconds) : '';
		}
		const hours = parseDeflateHours(deflateHours);
		if (hours === null) return '';
		return String(Math.round(hours * 3600));
	});

	function resetToAcp() {
		if (!recommendation) return;
		decision = recommendation.decision;
		note = recommendation.draftNote;
		audit = recommendation.internalNote ?? '';
		technicalFeatures = recommendation.technicalFeatures ?? '';
		initialDeflateSeconds = recommendation.deflateSeconds ?? null;
		deflateTouched = false;
		deflateHours =
			recommendation.deflateSeconds != null
				? String(Math.round((recommendation.deflateSeconds / 3600) * 100) / 100)
				: '';
		deflationReason =
			recommendation.deflationReason || (project ? getAriPrefilledDeflationReason(project) : '');
		if (recommendation.checks) checklistState = [...recommendation.checks];
		dirty = false;
		hasUnappliedUpdate = false;
		toaster.info({ title: 'Reset to ACP draft' });
	}

	async function copyText(label: string, text: string) {
		try {
			await navigator.clipboard.writeText(text);
			toaster.success({ title: `${label} copied` });
		} catch {
			toaster.error({ title: `Could not copy ${label}` });
		}
	}

	function insertSnippet(body: string) {
		note = note.trim() ? `${note.trimEnd()}\n\n${body}` : body;
		dirty = true;
	}

	const deflationReasonRequired = $derived(
		decision === 'approved' &&
			((parseDeflateHours(deflateHours) ?? 0) > 0 ||
				Boolean(project && hasAriAutomaticDeflation(project)))
	);

	function toggleChecklist(idx: number) {
		const next = [...checklistState];
		while (next.length <= idx) next.push(false);
		next[idx] = !next[idx];
		checklistState = next;
		dirty = true;
	}

	function buildDraftParams(): URLSearchParams {
		const params = new URLSearchParams();
		params.set('decision', decision);
		params.set('note', note);
		params.set('audit', audit);
		params.set('technicalFeatures', technicalFeatures);
		params.set('deflateSeconds', deflateSecondsValue);
		params.set('deflationReason', deflationReason);
		params.set('checksJson', JSON.stringify(checklistState));
		params.set('projectTitle', project?.ship.title ?? '');
		if (recommendation?.recommendationId) {
			params.set('recommendationId', recommendation.recommendationId);
		}
		return params;
	}

	function buildOptimisticHumanReview(): HumanReview {
		const parsedDeflate =
			deflateSecondsValue !== '' ? Number.parseInt(deflateSecondsValue, 10) : null;
		const deflateSeconds =
			parsedDeflate !== null && Number.isFinite(parsedDeflate) && parsedDeflate >= 0
				? parsedDeflate
				: null;

		let status: HumanReview['status'] = 'edited';
		if (recommendation) {
			if (recommendation.decision !== decision) {
				status = 'overridden';
			} else if (
				note === recommendation.draftNote &&
				audit === (recommendation.internalNote ?? '') &&
				technicalFeatures === (recommendation.technicalFeatures ?? '') &&
				deflateSeconds === (recommendation.deflateSeconds ?? null) &&
				deflationReason === (recommendation.deflationReason ?? '')
			) {
				status = 'accepted';
			}
		}

		return {
			recommendationId:
				recommendation?.recommendationId ??
				humanReview?.recommendationId ??
				`manual-${programSlug}-${projectId}`,
			projectId: projectId || humanReview?.projectId || '',
			programSlug: programSlug || humanReview?.programSlug || '',
			reviewerId: reviewerId || humanReview?.reviewerId || '',
			status,
			updatedAt: new Date().toISOString(),
			finalDecision: decision,
			editedDraft: {
				note,
				audit,
				technicalFeatures,
				deflateSeconds,
				deflationReason,
				checks: [...checklistState]
			}
		};
	}

	function saveDraftInBackground() {
		const params = buildDraftParams();
		const optimistic = buildOptimisticHumanReview();
		onDraftSaved?.(optimistic);
		dirty = false;
		hasUnappliedUpdate = false;

		void fetch(saveActionUrl, {
			method: 'POST',
			body: params,
			keepalive: true,
			headers: {
				accept: 'application/json',
				'x-sveltekit-action': 'true'
			}
		})
			.then((res) => {
				if (!res.ok) {
					toaster.error({
						title: 'Could not auto-save draft',
						description: 'Your changes are kept locally — return to Decision to save.'
					});
					return;
				}
				void invalidateAll();
			})
			.catch(() => {
				toaster.error({
					title: 'Could not auto-save draft',
					description: 'Your changes are kept locally — return to Decision to save.'
				});
			});
	}

	beforeNavigate(() => {
		if (!dirty || saving || sendingToAri || markingSubmitted) return;
		saveDraftInBackground();
	});

	async function sendToAri() {
		if (!onSendToAri || !daemonConnected || sendingToAri || saving) return;
		const ariTab = window.open('about:blank', '_blank');
		sendingToAri = true;
		saveMessage = null;
		try {
			if (formEl) {
				await fetch('?/saveDraft', {
					method: 'POST',
					body: new FormData(formEl),
					headers: { accept: 'application/json' }
				}).catch(() => {});
			}

			const draftPayload: AriDecisionDraft = {
				note,
				audit,
				technicalFeatures,
				deflationReason,
				adjustments: project?.draft?.adjustments ?? {},
				deflateSeconds: deflateSecondsValue ? Number.parseInt(deflateSecondsValue, 10) : null,
				collaboratorDeflates: project?.draft?.collaboratorDeflates ?? {},
				collaboratorNotes: project?.draft?.collaboratorNotes ?? {},
				fieldValues: project?.draft?.fieldValues ?? {},
				checks: checklistState,
				fixChecks: project?.draft?.fixChecks ?? []
			};

			const res = await onSendToAri(draftPayload);
			const targetUrl = res.ariUrl || ariUrl;
			const sentFd = new FormData();
			sentFd.set('decision', decision);
			sentFd.set('deflateSeconds', deflateSecondsValue);
			sentFd.set('ariUrl', targetUrl);
			sentFd.set('projectTitle', project?.ship.title ?? '');
			if (recommendation?.recommendationId) {
				sentFd.set('recommendationId', recommendation.recommendationId);
			}
			void fetch('?/recordSentToAri', {
				method: 'POST',
				body: sentFd,
				headers: { accept: 'application/json' }
			}).catch(() => {});
			if (ariTab && !ariTab.closed) {
				ariTab.location.href = targetUrl;
			} else {
				window.open(targetUrl, '_blank', 'noopener,noreferrer');
			}
			saveMessage = 'Draft saved to Ari and opened in a new tab.';
			dirty = false;
			hasUnappliedUpdate = false;
			void invalidateAll();
			toaster.success({
				title: 'Draft sent to Ari',
				description: 'Opened in Ari — review and submit there when ready.'
			});
		} catch (err) {
			if (ariTab && !ariTab.closed) {
				ariTab.close();
			}
			toaster.error({
				title: 'Could not send draft to Ari',
				description: err instanceof Error ? err.message : String(err)
			});
		} finally {
			sendingToAri = false;
		}
	}

	async function markSubmitted() {
		if (markingSubmitted || saving || sendingToAri) return;
		markingSubmitted = true;
		saveMessage = null;
		try {
			if (dirty && formEl) {
				await fetch('?/saveDraft', {
					method: 'POST',
					body: new FormData(formEl),
					headers: { accept: 'application/json' }
				}).catch(() => {});
			}
			const fd = new FormData();
			fd.set('decision', decision);
			fd.set('source', 'manual');
			if (recommendation?.recommendationId) {
				fd.set('recommendationId', recommendation.recommendationId);
			}
			if (project?.ship.title) {
				fd.set('projectTitle', project.ship.title);
			}
			const res = await fetch('?/markSubmitted', {
				method: 'POST',
				body: fd,
				headers: { 'x-sveltekit-action': 'true' }
			});
			if (!res.ok) {
				toaster.error({ title: 'Could not mark review as submitted' });
				return;
			}
			dirty = false;
			toaster.success({ title: 'Marked as submitted' });
			await goto('/dashboard/queue');
		} catch (err) {
			toaster.error({
				title: 'Could not mark review as submitted',
				description: err instanceof Error ? err.message : String(err)
			});
		} finally {
			markingSubmitted = false;
		}
	}

	async function reopenDraft() {
		if (reopening) return;
		reopening = true;
		try {
			const res = await fetch('?/reopenReview', {
				method: 'POST',
				body: new FormData(),
				headers: { 'x-sveltekit-action': 'true' }
			});
			if (!res.ok) {
				toaster.error({ title: 'Could not reopen review draft' });
				return;
			}
			await invalidateAll();
			toaster.info({ title: 'Review reopened' });
		} catch (err) {
			toaster.error({
				title: 'Could not reopen review draft',
				description: err instanceof Error ? err.message : String(err)
			});
		} finally {
			reopening = false;
		}
	}
</script>

<div class="space-y-6">
	{#if isMarkedSubmitted}
		<div
			class="card border-success-500/30 bg-success-500/10 flex flex-wrap items-center justify-between gap-3 border px-4 py-3 text-sm"
		>
			<div class="flex items-center gap-2">
				<CheckCheck class="text-success-500 h-4 w-4 shrink-0" />
				<span>
					{#if isAriDecided}
						Submitted in Ari — this review has been synced and removed from your active queue.
					{:else}
						Marked as submitted in ASH.
					{/if}
				</span>
			</div>
			<div class="flex flex-wrap items-center gap-2">
				{#if !isAriDecided}
					<button
						type="button"
						class="btn btn-sm preset-tonal-surface"
						disabled={reopening}
						onclick={() => void reopenDraft()}
					>
						{#if reopening}
							<LoaderCircle class="h-3.5 w-3.5 animate-spin" />
						{:else}
							<Undo2 class="h-3.5 w-3.5" />
						{/if}
						<span>Reopen draft</span>
					</button>
				{/if}
				<a href="/dashboard/queue" class="btn btn-sm preset-tonal-surface">Back to Queue</a>
			</div>
		</div>
	{/if}
	{#if recommendation}
		{@const isDeterministic = recommendation.source === 'deterministic'}
		<StageCard
			title={isDeterministic ? 'Deterministic Rejection' : 'ACP Recommendation'}
			description={isDeterministic
				? 'Generated automatically from failed blocking static checks — ACP did not run. Open the ACP tab if you want to run ACP anyway.'
				: "Immutable recommendation written by your daemon's ACP agent."}
		>
			<div class="space-y-3 text-xs">
				<div class="flex flex-wrap items-center justify-between gap-2">
					<div class="flex flex-wrap items-center gap-2">
						<span
							class="badge flex items-center gap-1 capitalize {recommendation.decision === 'approved'
								? 'preset-tonal-success'
								: recommendation.decision === 'changes'
									? 'preset-tonal-warning'
									: 'preset-tonal-error'}"
						>
							{#if isDeterministic}
								<ShieldAlert class="h-3.5 w-3.5" />
							{:else}
								<Bot class="h-3.5 w-3.5" />
							{/if}
							<span>{recommendation.decision}</span>
						</span>
						{#if recommendation.confidence !== undefined}
							<span class="badge preset-tonal-surface">
								{Math.round(recommendation.confidence * 100)}% confidence
							</span>
						{/if}
						{#if !isDeterministic}
							<span class="badge preset-tonal-surface">
								Demo: {recommendation.demoExpectation.replace('_', ' ')}
							</span>
						{/if}
					</div>

					<button type="button" class="btn btn-sm preset-tonal-surface" onclick={resetToAcp}>
						<RotateCcw class="h-3.5 w-3.5" />
						<span>{isDeterministic ? 'Reset to generated draft' : 'Reset to ACP draft'}</span>
					</button>
				</div>

				<p class="text-surface-700-300 text-sm">{recommendation.summary}</p>
			</div>
		</StageCard>
	{/if}

	{#if hasUnappliedUpdate}
		<div
			class="card border-warning-500/30 bg-warning-500/10 flex flex-wrap items-center justify-between gap-2 border px-4 py-2.5 text-xs"
		>
			<span>Newer draft or recommendation loaded, but your unsaved edits were kept.</span>
			<button
				type="button"
				class="btn btn-sm preset-tonal-warning"
				onclick={syncFromProps}
			>
				Load latest draft
			</button>
		</div>
	{/if}

	<form
		bind:this={formEl}
		method="POST"
		action="?/saveDraft"
		class="space-y-6"
		use:enhance={() => {
			saving = true;
			saveMessage = null;
			return async ({ result, update }) => {
				await update({ reset: false });
				saving = false;
				if (result.type === 'success') {
					dirty = false;
					hasUnappliedUpdate = false;
					const saved = (result.data as { review?: HumanReview } | undefined)?.review;
					if (saved) onDraftSaved?.(saved);
					saveMessage = 'Draft saved in ASH.';
					toaster.success({
						title: 'Draft saved',
						description: 'Use Send to Ari when ready to save a draft in Ari.'
					});
				} else if (result.type === 'failure') {
					toaster.error({
						title: 'Could not save draft',
						description: String(result.data?.error ?? 'Validation failed.')
					});
				}
			};
		}}
	>
		<input type="hidden" name="decision" value={decision} />
		<input type="hidden" name="deflateSeconds" value={deflateSecondsValue} />
		<input type="hidden" name="checksJson" value={JSON.stringify(checklistState)} />
		<input type="hidden" name="projectTitle" value={project?.ship.title ?? ''} />
		{#if recommendation}
			<input type="hidden" name="recommendationId" value={recommendation.recommendationId} />
		{/if}

		<StageCard
			title="Your Decision"
			description="Save your draft in ASH or send it as a draft to Ari. ASH does not submit decisions directly."
		>
			<div class="grid gap-3 sm:grid-cols-3">
				<OptionCard selected={decision === 'approved'} class="flex flex-col gap-1.5 p-4">
					<input
						type="radio"
						class="sr-only"
						name="decisionChoice"
						value="approved"
						checked={decision === 'approved'}
						onchange={() => {
							decision = 'approved';
							dirty = true;
						}}
					/>
					<div class="flex items-center gap-1.5 text-sm font-semibold">
						<CheckCircle2 class="text-success-500 h-4 w-4" />
						<span>Approve</span>
					</div>
					<p class="text-surface-500 text-xs">Accept the submission as-is or deflated.</p>
				</OptionCard>

				<OptionCard
					selected={decision === 'changes'}
					tone="warning"
					class="flex flex-col gap-1.5 p-4"
				>
					<input
						type="radio"
						class="sr-only"
						name="decisionChoice"
						value="changes"
						checked={decision === 'changes'}
						onchange={() => {
							decision = 'changes';
							dirty = true;
						}}
					/>
					<div class="flex items-center gap-1.5 text-sm font-semibold">
						<AlertTriangle class="text-warning-500 h-4 w-4" />
						<span>Request Changes</span>
					</div>
					<p class="text-surface-500 text-xs">Ask the maker to fix issues and reship.</p>
				</OptionCard>

				<OptionCard selected={decision === 'rejected'} class="flex flex-col gap-1.5 p-4">
					<input
						type="radio"
						class="sr-only"
						name="decisionChoice"
						value="rejected"
						checked={decision === 'rejected'}
						onchange={() => {
							decision = 'rejected';
							dirty = true;
						}}
					/>
					<div class="flex items-center gap-1.5 text-sm font-semibold">
						<XCircle class="text-error-500 h-4 w-4" />
						<span>Reject</span>
					</div>
					<p class="text-surface-500 text-xs">Reject the submission outright.</p>
				</OptionCard>
			</div>

			<div class="space-y-4">
				<div class="space-y-1.5">
					<div class="flex flex-wrap items-center justify-between gap-2">
						<label for="note-to-maker" class="label-text text-sm font-medium">Note to maker</label>
						<div class="flex items-center gap-2">
							{#if project && project.snippets.length > 0}
								<select
									class="select h-8 w-auto text-xs"
									aria-label="Insert snippet"
									onchange={(e) => {
										const el = e.currentTarget as HTMLSelectElement;
										if (el.value) {
											insertSnippet(el.value);
											el.value = '';
										}
									}}
								>
									<option value="">Insert snippet...</option>
									{#each project.snippets as snippet (snippet.id)}
										<option value={snippet.body}>{snippet.name}</option>
									{/each}
								</select>
							{/if}
							<button
								type="button"
								class="btn btn-sm preset-tonal-surface"
								onclick={() => void copyText('Note', note)}
							>
								<Copy class="h-3.5 w-3.5" />
								<span>Copy</span>
							</button>
						</div>
					</div>
					<textarea
						id="note-to-maker"
						name="note"
						rows="6"
						class="textarea text-sm"
						placeholder="Write constructive feedback for the maker..."
						bind:value={note}
						oninput={() => (dirty = true)}
					></textarea>
				</div>

				<div class="space-y-1.5">
					<div class="flex items-center justify-between gap-2">
						<label for="internal-audit" class="label-text text-sm font-medium">
							Internal audit note
						</label>
						<button
							type="button"
							class="btn btn-sm preset-tonal-surface"
							onclick={() => void copyText('Audit note', audit)}
						>
							<Copy class="h-3.5 w-3.5" />
							<span>Copy</span>
						</button>
					</div>
					<textarea
						id="internal-audit"
						name="audit"
						rows="8"
						class="textarea text-sm"
						placeholder="Justification visible to reviewers..."
						bind:value={audit}
						oninput={() => (dirty = true)}
					></textarea>
				</div>

				<div class="space-y-1.5">
					<div class="flex items-center justify-between gap-2">
						<label for="tech-features" class="label-text text-sm font-medium">
							Technical features
						</label>
						<button
							type="button"
							class="btn btn-sm preset-tonal-surface"
							onclick={() => void copyText('Technical features', technicalFeatures)}
						>
							<Copy class="h-3.5 w-3.5" />
							<span>Copy</span>
						</button>
					</div>
					<textarea
						id="tech-features"
						name="technicalFeatures"
						rows="4"
						class="textarea text-sm"
						placeholder="Notable technical features..."
						bind:value={technicalFeatures}
						oninput={() => (dirty = true)}
					></textarea>
				</div>
			</div>

			{#if project?.rules.allowDeflation !== false}
				<div class="border-surface-200-800 space-y-2 border-t pt-4">
					{#if decision !== 'approved'}
						<p class="text-surface-500 text-xs">
							Deflations aren't needed on changes or rejections — Ari's default deflations are kept.
						</p>
					{/if}
					<div class="grid gap-4 sm:grid-cols-[12rem_1fr]">
						<label class="label space-y-1">
							<span class="label-text text-sm font-medium">Deflate (hours)</span>
							<input
								type="number"
								min="0"
								step="0.25"
								class="input text-sm"
								placeholder="0"
								bind:value={deflateHours}
								oninput={() => {
									deflateTouched = true;
									dirty = true;
								}}
							/>
						</label>
						<label class="label space-y-1">
							<span class="label-text text-sm font-medium">Deflation reason</span>
							<textarea
								name="deflationReason"
								rows="2"
								class="textarea text-sm"
								placeholder={deflationReasonRequired
									? 'Required (includes Ari automatic / Fraud Squad cut notes)'
									: decision === 'approved'
										? 'Why hours were adjusted (optional when 0h deflated)'
										: "Keep Ari's default deflation note (optional)"}
								bind:value={deflationReason}
								oninput={() => (dirty = true)}
							></textarea>
						</label>
					</div>
				</div>
			{/if}

			{#if project && project.checklist.length > 0}
				<div class="border-surface-200-800 space-y-2 border-t pt-4">
					<div class="text-sm font-medium">Program Checklist</div>
					<div class="space-y-2">
						{#each project.checklist as item, idx (idx)}
							<label class="flex cursor-pointer items-center gap-2.5 text-sm">
								<input
									type="checkbox"
									class="checkbox"
									checked={Boolean(checklistState[idx])}
									onchange={() => toggleChecklist(idx)}
								/>
								<span>{item.label}</span>
							</label>
						{/each}
					</div>
				</div>
			{/if}
		</StageCard>

		<div class="flex flex-wrap items-center justify-between gap-3">
			<div class="text-surface-500 text-xs">
				{#if saveMessage}
					{saveMessage}
				{:else if humanReview}
					Last saved · Status: <span class="capitalize">{humanReview.status}</span>
				{:else}
					Save a draft to Ari and open it there to review and submit — ASH does not submit decisions directly.
				{/if}
			</div>

			<div class="flex flex-wrap items-center gap-2">
				<a href={ariUrl} target="_blank" rel="noreferrer" class="btn preset-tonal-surface">
					<span>Open in Ari</span>
					<ExternalLink class="h-4 w-4" />
				</a>
				{#if !isMarkedSubmitted}
					<button
						type="button"
						class="btn preset-tonal-success"
						disabled={markingSubmitted || saving || sendingToAri}
						onclick={() => void markSubmitted()}
						title="Mark this review as submitted in Ari and return to the queue"
					>
						{#if markingSubmitted}
							<LoaderCircle class="h-4 w-4 animate-spin" />
							<span>Marking...</span>
						{:else}
							<CheckCheck class="h-4 w-4" />
							<span>Mark submitted</span>
						{/if}
					</button>
				{/if}
				<button
					type="submit"
					class="btn preset-tonal-surface"
					disabled={saving || sendingToAri || markingSubmitted}
				>
					{#if saving}
						<LoaderCircle class="h-4 w-4 animate-spin" />
						<span>Saving...</span>
					{:else}
						<Save class="h-4 w-4" />
						<span>Save draft in ASH</span>
					{/if}
				</button>
				<button
					type="button"
					class="btn preset-filled-primary-500"
					disabled={!daemonConnected || sendingToAri || saving || markingSubmitted}
					title={!daemonConnected
						? 'Connect your local daemon to send drafts to Ari'
						: 'Save draft to Ari and open it in a new tab'}
					onclick={() => void sendToAri()}
				>
					{#if sendingToAri}
						<LoaderCircle class="h-4 w-4 animate-spin" />
						<span>Sending...</span>
					{:else}
						<Send class="h-4 w-4" />
						<span>Send to Ari</span>
					{/if}
				</button>
			</div>
		</div>
	</form>
</div>
