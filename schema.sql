-- Atacado Continental: tabelas do sistema no Supabase.
-- Rode este arquivo inteiro UMA vez no SQL Editor do projeto.
-- Todas as tabelas têm RLS ligado: só o usuário logado enxerga e altera os próprios dados.

create table if not exists public.devices (
  id text primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  modelo text not null,
  capacidade text not null default '',
  cor text not null default '',
  imei text not null default '',
  custo_compra numeric(12,2) not null default 0,
  data_compra date,
  fornecedor text not null default '',
  status text not null default 'estoque' check (status in ('estoque','manutencao','vendido')),
  obs text not null default '',
  venda_valor numeric(12,2) not null default 0,
  venda_data date,
  created_at timestamptz not null default now()
);

create table if not exists public.clients (
  id text primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  nome text not null,
  cpf text not null default '',
  telefone text not null default '',
  cidade text not null default '',
  endereco text not null default '',
  obs text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists public.maintenances (
  id text primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  device_id text not null references public.devices(id) on delete cascade,
  data date not null,
  descricao text not null default '',
  custo numeric(12,2) not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.contracts (
  id text primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  client_id text not null references public.clients(id),
  device_id text not null references public.devices(id),
  mensalidade numeric(12,2) not null check (mensalidade > 0),
  adiantadas int not null default 0 check (adiantadas >= 0),
  parcelas int not null check (parcelas between 1 and 60),
  inicio date not null,
  primeiro_venc date not null,
  obs text not null default '',
  status text not null default 'ativo' check (status in ('ativo','encerrado')),
  encerrado_em date,
  created_at timestamptz not null default now()
);

create table if not exists public.payments (
  id text primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  contract_id text not null references public.contracts(id) on delete cascade,
  numero int not null,
  vencimento date not null,
  valor numeric(12,2) not null,
  pago_em date,
  valor_pago numeric(12,2) not null default 0,
  multa numeric(12,2) not null default 0,
  forma text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists public.settings (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  nome_loja text not null default 'Atacado Continental',
  pix text not null default '',
  imposto_pct numeric(6,3) not null default 0.75,
  multa_dia_pct numeric(6,3) not null default 5,
  regua jsonb not null default '{"12": 5.5, "24": 6, "36": 6.5, "48": 7}',
  created_at timestamptz not null default now()
);

alter table public.devices enable row level security;
alter table public.clients enable row level security;
alter table public.maintenances enable row level security;
alter table public.contracts enable row level security;
alter table public.payments enable row level security;
alter table public.settings enable row level security;

drop policy if exists "dono acessa aparelhos" on public.devices;
create policy "dono acessa aparelhos" on public.devices for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "dono acessa clientes" on public.clients;
create policy "dono acessa clientes" on public.clients for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "dono acessa manutencoes" on public.maintenances;
create policy "dono acessa manutencoes" on public.maintenances for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "dono acessa contratos" on public.contracts;
create policy "dono acessa contratos" on public.contracts for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "dono acessa parcelas" on public.payments;
create policy "dono acessa parcelas" on public.payments for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "dono acessa configuracoes" on public.settings;
create policy "dono acessa configuracoes" on public.settings for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
