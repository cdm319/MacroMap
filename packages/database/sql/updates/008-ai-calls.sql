create table ai_call (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references household(id) on delete cascade,
  feature text not null,
  model text not null,
  prompt_version text not null,
  status text not null,
  input_tokens integer,
  output_tokens integer,
  estimated_cost_microusd integer not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint ai_call_status_valid check (
    status in ('reserved', 'succeeded', 'invalid', 'failed')
  ),
  constraint ai_call_tokens_nonnegative check (
    coalesce(input_tokens, 0) >= 0 and coalesce(output_tokens, 0) >= 0
  ),
  constraint ai_call_cost_nonnegative check (estimated_cost_microusd >= 0)
);
--> statement-breakpoint
create index ai_call_household_created_index
  on ai_call (household_id, created_at);
