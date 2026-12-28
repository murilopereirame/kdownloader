<script lang="ts">
  import { Checkbox } from '$lib/components/ui/checkbox/index.js';
  import * as Field from '$lib/components/ui/field/index.js';

  let { label, checked = $bindable(false), onchange }: { label: string; checked?: boolean; onchange?: (checked: boolean) => void } = $props();
  const id = $props.id();
</script>

<Field.Field orientation="horizontal" class="w-auto pointer-coarse:min-h-10">
  <Checkbox {id} bind:checked onCheckedChange={onchange} />
  <Field.Label for={id} class="font-normal">{label}</Field.Label>
</Field.Field>
