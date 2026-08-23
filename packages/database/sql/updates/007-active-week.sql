alter table weekly_plan
  add column meal_snapshots jsonb,
  add column approved_at timestamptz;

--> statement-breakpoint

create table grocery_list (
  weekly_plan_id uuid primary key references weekly_plan(id) on delete cascade,
  version integer not null default 1,
  items jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint grocery_list_version_positive check (version > 0)
);
