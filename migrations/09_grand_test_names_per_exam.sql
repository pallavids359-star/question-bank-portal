-- =====================================================================
-- Rename the two existing Grand Test papers to per-exam names:
--   JEE  paper "GT1" -> "JEE GT1"
--   NEET paper "GT2" -> "NEET GT1"
--
-- RUN THIS ONLY IN THE CONTROL SUPABASE PROJECT (SQL Editor).
-- Only the paper name changes (source column + the copy of the name inside
-- the paper metadata). Safe to run twice: the second run changes nothing.
-- If a target name is already used by another paper it stops, unchanged.
-- =====================================================================

begin;

do $$
declare
  r record;
  marker text;
  meta jsonb;
  new_solution text;
  renamed integer;
begin
  for r in
    select * from (values ('JEE', 'GT1', 'JEE GT1'), ('NEET', 'GT2', 'NEET GT1'))
      as m(exam, old_name, new_name)
  loop
    if exists (select 1 from public.questions
               where source = r.old_name and r.exam = any(exams)
                 and klass in ('Full Syllabus', 'Class Full Syllabus')
                 and chapter <> 'Previous Year Questions')
       and exists (select 1 from public.questions where source = r.new_name) then
      raise exception 'A paper named % already exists. Nothing was changed.', r.new_name;
    end if;

    renamed := 0;
    declare
      q record;
    begin
      for q in
        select id, solution_text from public.questions
        where source = r.old_name and r.exam = any(exams)
          and klass in ('Full Syllabus', 'Class Full Syllabus')
          and chapter <> 'Previous Year Questions'
        for update
      loop
        new_solution := q.solution_text;
        marker := substring(q.solution_text from '\[QBP_DATA:([A-Za-z0-9+/=]*)\]');
        if marker <> '' then
          meta := convert_from(decode(marker, 'base64'), 'UTF8')::jsonb;
          if jsonb_typeof(meta -> 'grandTest') = 'object' then
            meta := jsonb_set(meta, '{grandTest,paper}', to_jsonb(r.new_name));
            new_solution := replace(
              q.solution_text,
              '[QBP_DATA:' || marker || ']',
              '[QBP_DATA:' || replace(encode(convert_to(meta::text, 'UTF8'), 'base64'), E'\n', '') || ']'
            );
          end if;
        end if;
        update public.questions
          set source = r.new_name, solution_text = new_solution
          where id = q.id;
        renamed := renamed + 1;
      end loop;
    end;
    raise notice '% % -> %: % question(s)', r.exam, r.old_name, r.new_name, renamed;
  end loop;
end;
$$;

commit;

-- Verification: expect "JEE GT1" and "NEET GT1", and no plain GT1 / GT2.
select source as paper, exams, count(*) as questions
from public.questions
where klass in ('Full Syllabus', 'Class Full Syllabus')
  and chapter <> 'Previous Year Questions'
group by source, exams
order by source;
