<script lang="ts">
  import * as Field from '$lib/components/ui/field/index.js';
  import * as Select from '$lib/components/ui/select/index.js';

  interface Props {
    label: string;
    options: { value: string; label: string }[];
    value: string;
    onchange?: (value: string) => void;
  }
  let { label, options, value = $bindable(), onchange }: Props = $props();
  const id = $props.id();
</script>

<Field.Field>
  <Field.Label for={id}>{label}</Field.Label>
  <Select.Root type="single" bind:value onValueChange={onchange} items={options}>
    <Select.Trigger {id} class="w-full">{options.find((option) => option.value === value)?.label}</Select.Trigger>
    <Select.Content>
      {#each options as option (option.value)}
        <Select.Item value={option.value} label={option.label} />
      {/each}
    </Select.Content>
  </Select.Root>
</Field.Field>
