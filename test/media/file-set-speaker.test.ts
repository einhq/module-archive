/**
 * `file-set-speaker` on a recording voiceprinted by a stub EMS: lines given to a voice, a person,
 * someone new and nobody, what `media-details` tells of them, and that a new voiceprint and a new
 * recognition leave them as they were said.
 */

import type { MediaDetails } from '@archive/media/api';
import { assignSpeakersForFile } from '@archive/media/speaker-assign';
import { ALBUMS_ROOT, PEOPLE_ROOT } from '@archive/paths';
import { assertEquals, assertStringIncludes } from '@std/assert';
import { ADMIN_ACCESS, createTestContext, testCommands } from '@ein/testing';
import { startStubEms } from '@ems/testing';

// Not booted: no pipeline decides the voices behind the test's back.
const testCtx = createTestContext({ modules: ['archive'] });

const DISA = [1, 0, 0, 0];
const EDVIN = [0, 1, 0, 0];

Deno.test({ name: 'file-set-speaker', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  const { vfs } = await testCtx.setup();
  const client = await testCtx.server.createShellClient();
  const cmd = testCommands(client);

  let speakers = [
    { id: 'speaker_0', turns: [[0, 6], [10, 14]], talkSeconds: 10, vector: DISA },
    { id: 'speaker_1', turns: [[6, 10]], talkSeconds: 4, vector: EDVIN },
  ];
  const stub = startStubEms({
    ops: {
      'speech.voiceprint': () => ({
        result: {
          speech: true,
          audio: true,
          duration: 20,
          turns: [...speakers.flatMap((s) => s.turns.map(([start, end]) => ({ start, end, speaker: s.id }))), { start: 15, end: 16, speaker: null }],
          speakers,
        },
        producer: 'diar+titanet',
      }),
    },
  });
  const voiceprint = async () => assertEquals((await client.exec(`CFG_EMS_URL=${stub.url} voiceprint-file -f ${file}`)).success, true);

  const file = `${ALBUMS_ROOT}/fest/files/tal.m4a`;
  const dir = `${file}/metadata/transcript/speakers`;
  const set = (lines: string) => client.execJson<{ speakers: number; created: { path: string; name: string }[] }>(`file-set-speaker ${file} ${lines}`);
  const voicesNow = async () => {
    const details = await client.execJson<MediaDetails>(`media-details ${file}`);
    return {
      voices: Object.fromEntries(details.speakers.map((speaker) => [speaker.personName ?? speaker.speaker, speaker.turns])),
      cleared: details.clearedTurns,
      unattributed: details.unattributedTurns,
    };
  };
  const attrsOf = (path: string) => vfs.get<Record<string, unknown>>(ADMIN_ACCESS, path).then((node) => node.attrs);
  const names = async () => (await vfs.children(ADMIN_ACCESS, dir)).map((child) => child.name).sort();

  try {
    await cmd.shouldSucceed(`mkdir -p ${ALBUMS_ROOT}/fest/files`);
    await cmd.shouldSucceed(`mknode -t file ${file} --as name=tal.m4a --as mimetype=audio/mp4`);

    await t.step('a recording with no transcript has no lines to set', async () => {
      assertStringIncludes((await client.exec(`file-set-speaker ${file} 1-2=none`)).error ?? '', 'no transcript');
    });

    await cmd.shouldSucceed(`mkdir -p ${file}/metadata`);
    await cmd.shouldSucceed(`mknode -t file ${file}/metadata/transcript --as mimetype=text/vtt --ab speech=true`);
    await cmd.shouldSucceed(`person-create ${PEOPLE_ROOT}/anna-exempel --name 'Anna Exempel'`);
    await voiceprint();

    await t.step('nothing is written when one of the lines cannot be', async () => {
      for (const bad of ['2-1=s0', '1-2', '1-2=s9', `1-2=${PEOPLE_ROOT}/ingen`, '1-2=new:']) {
        assertEquals((await client.exec(`file-set-speaker ${file} 1-2=none '${bad}'`)).success, false, bad);
      }
      assertEquals(await voicesNow(), { voices: { speaker_0: [[0, 6], [10, 14]], speaker_1: [[6, 10]] }, cleared: [], unattributed: [[15, 16]] });
    });

    await t.step('lines go to another voice, a person, someone new and nobody', async () => {
      const answer = await set(`0-2=s1 2-4=${PEOPLE_ROOT}/anna-exempel '10-11=new:Bo Exempel' 12-13=none 15-16=${PEOPLE_ROOT}/anna-exempel`);
      assertEquals([answer.speakers, answer.created], [4, [{ path: `${PEOPLE_ROOT}/Bo_Exempel`, name: 'Bo Exempel' }]]);
      assertEquals(await voicesNow(), {
        voices: {
          speaker_0: [[4, 6], [11, 12], [13, 14]],
          speaker_1: [[0, 2], [6, 10]],
          'Anna Exempel': [[2, 4], [15, 16]],
          'Bo Exempel': [[10, 11]],
        },
        cleared: [[12, 13]],
        unattributed: [],
      });
      assertEquals(await names(), ['s0', 's1', 's2', 's3']);
      assertEquals((await attrsOf(`${dir}/s2`)).personSource, 'manual');
    });

    await t.step('who is heard in it is told of the person too', async () => {
      const heard = await client.execJson<{ voices: { filePath: string; talkSeconds: number }[] }>(`person-voices ${PEOPLE_ROOT}/anna-exempel`);
      assertEquals(heard.voices.map((voice) => [voice.filePath, voice.talkSeconds]), [[file, 3]]);
    });

    await t.step('a new voiceprint, the voices numbered anew, leaves the lines as they were said', async () => {
      speakers = [
        { id: 'speaker_0', turns: [[6, 9.5]], talkSeconds: 3.5, vector: EDVIN },
        { id: 'speaker_1', turns: [[0, 6], [9.5, 14]], talkSeconds: 10.5, vector: DISA },
      ];
      await voiceprint();
      assertEquals(await voicesNow(), {
        voices: {
          speaker_0: [[0, 2], [6, 9.5]],
          speaker_1: [[4, 6], [9.5, 10], [11, 12], [13, 14]],
          'Anna Exempel': [[2, 4], [15, 16]],
          'Bo Exempel': [[10, 11]],
        },
        cleared: [[12, 13]],
        unattributed: [],
      });
    });

    await t.step('recognition can still find a voice to be the person a line was given to by hand', async () => {
      const other = `${ALBUMS_ROOT}/fest/files/annat.m4a`;
      const voice = `${other}/metadata/transcript/speakers/s0`;
      await cmd.shouldSucceed(`mknode -t file ${other} --as name=annat.m4a --as mimetype=audio/mp4`);
      await cmd.shouldSucceed(`mkdir -p ${other}/metadata/transcript/speakers`);
      const anna = (await vfs.get(ADMIN_ACCESS, `${PEOPLE_ROOT}/anna-exempel`)).id;
      await cmd.shouldSucceed(`mknode -t embedding ${voice} --as embeddingType=voice --an capacity=4 --as personId=${anna} --as personSource=manual`);
      const handle = await vfs.open(ADMIN_ACCESS, voice, { mode: 'w' });
      await handle.write(new TextEncoder().encode(JSON.stringify(DISA)));
      await handle.close();

      await assignSpeakersForFile(vfs, ADMIN_ACCESS, file, { create: false });
      assertEquals((await attrsOf(`${dir}/s1`)).personId, anna);
      // Given a line, a voice keeps who it is when recognition decides again; without one it does not.
      await vfs.update(ADMIN_ACCESS, voice, { attrs: { personId: (await vfs.get(ADMIN_ACCESS, `${PEOPLE_ROOT}/Bo_Exempel`)).id } });
      await set('13-14=s1');
      await assignSpeakersForFile(vfs, ADMIN_ACCESS, file, { create: false, reassign: true });
      assertEquals((await attrsOf(`${dir}/s1`)).personId, anna);
    });

    await t.step('a voice every line of which is taken is nobody’s, and is heard again when they are given back', async () => {
      const unnamed = await client.execJson<{ person: { id: string; path: string } }>(`person-detach --to-new-person ${dir}/s0`);
      await set('0-2=none 5.9-9.6=none');
      const silent = await attrsOf(`${dir}/s0`);
      assertEquals([silent.turns, silent.personId, silent.assignLocked, silent.silenced], [[], undefined, true, true]);
      assertEquals('speaker_0' in (await voicesNow()).voices, false);
      // The unnamed person it was holds nothing else.
      assertEquals(await vfs.exists(ADMIN_ACCESS, unnamed.person.path), false);

      await set('0-14=auto');
      const back = await attrsOf(`${dir}/s0`);
      assertEquals([back.turns, back.assignLocked, back.silenced, back.heardTurns], [[[6, 9.5]], undefined, undefined, undefined]);
    });

    await t.step('a person made a voice by hand goes with their last line', async () => {
      assertEquals(await names(), ['s0', 's1', 's2']);
      await set('15-16=auto');
      assertEquals(await names(), ['s0', 's1']);
      assertEquals((await voicesNow()).unattributed, [[15, 16]]);
      assertEquals(await vfs.exists(ADMIN_ACCESS, `${PEOPLE_ROOT}/anna-exempel`), true);
    });

    await t.step('a recording never voiceprinted takes a speaker, which its first voiceprint keeps', async () => {
      const path = `${ALBUMS_ROOT}/fest/files/ny.m4a`;
      await cmd.shouldSucceed(`mknode -t file ${path} --as name=ny.m4a --as mimetype=audio/mp4`);
      await cmd.shouldSucceed(`mkdir -p ${path}/metadata`);
      await cmd.shouldSucceed(`mknode -t file ${path}/metadata/transcript --as mimetype=text/vtt --ab speech=true`);
      await cmd.shouldSucceed(`file-set-speaker ${path} 1-3=${PEOPLE_ROOT}/anna-exempel`);
      assertEquals((await attrsOf(path)).speakersAt, undefined);
      assertEquals((await client.exec(`CFG_EMS_URL=${stub.url} voiceprint-file ${path}`)).success, true);
      const details = await client.execJson<MediaDetails>(`media-details ${path}`);
      assertEquals(details.speakers.map((speaker) => [speaker.personName, speaker.setTurns]), [[undefined, undefined], ['Anna Exempel', [[1, 3]]], [undefined, undefined]]);
    });
  } finally {
    await stub.close();
    await client.close();
    await testCtx.teardown();
  }
});
