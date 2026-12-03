<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import { Label } from '$lib/components/ui/label';
  import { Segmented } from '$lib/components/ui/segmented';
  import { Textarea } from '$lib/components/ui/textarea';
  import type {
    DecisionPlaygroundState,
    DecisionQuestionDraft,
    DecisionQuestionKind,
  } from '../client/decision-state.svelte';
  import Plus from '@lucide/svelte/icons/plus';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import X from '@lucide/svelte/icons/x';

  let { state }: { state: DecisionPlaygroundState } = $props();

  const typeOptions: ReadonlyArray<{ value: DecisionQuestionKind; label: string }> = [
    { value: 'noul', label: 'Yes / No' },
    { value: 'choice', label: 'Choice' },
    { value: 'score', label: 'Score' },
  ];

  function inputValue(event: Event): string {
    return (event.target as HTMLInputElement | HTMLTextAreaElement).value;
  }

  function updateChoiceOptionKey(
    question: DecisionQuestionDraft,
    optionId: string,
    key: string,
  ): void {
    state.updateChoiceOption(question.localId, optionId, { key });
  }
</script>

<div class="space-y-3">
  {#each state.questions as question (question.localId)}
    <div class="space-y-3 rounded-lg border border-border p-3">
      <div class="flex flex-wrap items-center gap-2">
        <Input
          value={question.key}
          oninput={(event) => state.updateQuestion(question.localId, { key: inputValue(event) })}
          placeholder="question_key"
          aria-label="Question key"
          class="h-8 w-44 font-mono text-label"
        />
        <Segmented
          value={question.type}
          options={typeOptions}
          ariaLabel={`Question type for ${question.key || 'new question'}`}
          onValueChange={(value) => state.setQuestionType(question.localId, value)}
        />
        <Button
          variant="ghost"
          size="icon-sm"
          class="ml-auto text-muted-foreground hover:text-destructive"
          title="Remove question"
          onclick={() => state.removeQuestion(question.localId)}
        >
          <Trash2 class="size-3.5" />
        </Button>
      </div>

      <div class="space-y-1.5">
        <Label class="text-caption font-medium text-muted-foreground">Instructions</Label>
        <Textarea
          value={question.instructions}
          oninput={(event) =>
            state.updateQuestion(question.localId, { instructions: inputValue(event) })}
          placeholder="What should the model decide?"
          class="min-h-16 text-body"
        />
      </div>

      {#if question.type === 'noul'}
        <div class="grid gap-2 sm:grid-cols-2">
          <div class="space-y-1.5">
            <Label class="text-caption font-medium text-muted-foreground">True means</Label>
            <Input
              value={question.trueCriteria}
              oninput={(event) =>
                state.updateQuestion(question.localId, { trueCriteria: inputValue(event) })}
              placeholder="Optional"
              class="h-8 text-label"
            />
          </div>
          <div class="space-y-1.5">
            <Label class="text-caption font-medium text-muted-foreground">False means</Label>
            <Input
              value={question.falseCriteria}
              oninput={(event) =>
                state.updateQuestion(question.localId, { falseCriteria: inputValue(event) })}
              placeholder="Optional"
              class="h-8 text-label"
            />
          </div>
        </div>
      {:else if question.type === 'choice'}
        <div class="space-y-1.5">
          <Label class="text-caption font-medium text-muted-foreground">Options</Label>
          <div class="space-y-1.5">
            {#each question.choiceOptions as option (option.id)}
              <div class="flex items-center gap-1.5">
                <Input
                  value={option.key}
                  oninput={(event) =>
                    updateChoiceOptionKey(question, option.id, inputValue(event))}
                  placeholder="key"
                  aria-label="Option key"
                  class="h-8 w-32 font-mono text-label"
                />
                <Input
                  value={option.description}
                  oninput={(event) =>
                    state.updateChoiceOption(question.localId, option.id, {
                      description: inputValue(event),
                    })}
                  placeholder="Description"
                  aria-label="Option description"
                  class="h-8 min-w-0 flex-1 text-label"
                />
                <Button
                  variant="ghost"
                  size="icon-sm"
                  class="text-muted-foreground hover:text-destructive"
                  title="Remove option"
                  onclick={() => state.removeChoiceOption(question.localId, option.id)}
                >
                  <X class="size-3.5" />
                </Button>
              </div>
            {/each}
          </div>
          <Button
            variant="ghost"
            size="sm"
            class="h-7 gap-1 px-2 text-caption"
            onclick={() => state.addChoiceOption(question.localId)}
          >
            <Plus class="size-3" />
            Add option
          </Button>
        </div>
      {:else}
        <div class="space-y-1.5">
          <Label class="text-caption font-medium text-muted-foreground">
            Levels, low to high
          </Label>
          <div class="space-y-1.5">
            {#each question.scoreLevels as level, index (index)}
              <div class="flex items-center gap-1.5">
                <span class="w-5 shrink-0 text-right font-mono text-caption text-muted-foreground">
                  {index + 1}
                </span>
                <Input
                  value={level}
                  oninput={(event) =>
                    state.updateScoreLevel(question.localId, index, inputValue(event))}
                  placeholder="Level"
                  aria-label={`Level ${index + 1}`}
                  class="h-8 min-w-0 flex-1 text-label"
                />
                <Button
                  variant="ghost"
                  size="icon-sm"
                  class="text-muted-foreground hover:text-destructive"
                  title="Remove level"
                  onclick={() => state.removeScoreLevel(question.localId, index)}
                >
                  <X class="size-3.5" />
                </Button>
              </div>
            {/each}
          </div>
          <Button
            variant="ghost"
            size="sm"
            class="h-7 gap-1 px-2 text-caption"
            onclick={() => state.addScoreLevel(question.localId)}
          >
            <Plus class="size-3" />
            Add level
          </Button>
        </div>
      {/if}
    </div>
  {/each}

  <Button
    variant="outline"
    size="sm"
    class="h-8 gap-1.5"
    onclick={() => state.addQuestion()}
  >
    <Plus class="size-3.5" />
    Add question
  </Button>
</div>
