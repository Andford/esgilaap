-- =====================================================================
-- 0062  Datos de salud y emergencia de la alumna, y embudo de prospectos.
-- =====================================================================
alter table public.students add column if not exists blood_type text;
alter table public.students add column if not exists allergies text;
alter table public.students add column if not exists medical_conditions text;
alter table public.students add column if not exists medications text;
alter table public.students add column if not exists insurance text;
alter table public.students add column if not exists emergency_name text;
alter table public.students add column if not exists emergency_phone text;

-- Embudo: nuevo → contactado → clase muestra → inscrita (o perdido, con motivo)
alter table public.students add column if not exists prospect_stage text check (prospect_stage is null or prospect_stage in ('nuevo', 'contactado', 'clase_muestra', 'inscrita', 'perdido'));
alter table public.students add column if not exists next_contact_on date;
alter table public.students add column if not exists lost_reason text;
update public.students set prospect_stage = case when exists (select 1 from public.trial_classes t where t.student_id = students.id and t.cancelled_at is null) then 'clase_muestra' else 'nuevo' end
  where kind = 'prospecto' and prospect_stage is null;
update public.students set prospect_stage = 'inscrita' where kind = 'alumna' and prospect_stage is null and became_student_on is not null;

-- Los datos de salud viajan con la alumna ligada en la otra sucursal
create or replace function app.sync_person() returns trigger
language plpgsql security definer set search_path = public, app as $$
begin
  if new.person_id is null or pg_trigger_depth() > 1 then return new; end if;
  if (new.email, new.curp, new.birth_date, new.guardian_name, new.guardian_phone, new.phone, new.photo_path, new.gender,
      new.blood_type, new.allergies, new.medical_conditions, new.medications, new.insurance, new.emergency_name, new.emergency_phone)
     is not distinct from (old.email, old.curp, old.birth_date, old.guardian_name, old.guardian_phone, old.phone, old.photo_path, old.gender,
      old.blood_type, old.allergies, old.medical_conditions, old.medications, old.insurance, old.emergency_name, old.emergency_phone) then return new; end if;
  update public.students set email = new.email, curp = new.curp, birth_date = new.birth_date, guardian_name = new.guardian_name,
    guardian_phone = new.guardian_phone, phone = new.phone, photo_path = new.photo_path, gender = new.gender,
    blood_type = new.blood_type, allergies = new.allergies, medical_conditions = new.medical_conditions, medications = new.medications,
    insurance = new.insurance, emergency_name = new.emergency_name, emergency_phone = new.emergency_phone
  where person_id = new.person_id and id <> new.id;
  return new;
end $$;
notify pgrst, 'reload schema';
