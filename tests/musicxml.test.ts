import { describe, expect, it } from 'vitest';
import { createDemoLibrary } from '../src/core/model/defaults';
import { exportToMusicXml, importFromMusicXml } from '../src/core/musicxml/musicXmlCodec';

describe('MusicXML 4.0 Codec', () => {
  it('round-trips a full Cifra song losslessly including w/G, N.C., free text, audio link & BeatSyncMap', () => {
    const { songs } = createDemoLibrary();
    const song = songs[0]; // O Mar Serenou
    song.measures[0].slots[1].rawText = 'w/A';
    song.measures[1].annotations.push({ id: 'a1', text: 'só surdo', position: 'above' });
    song.measures[4].slots[1].rawText = 'breque!';
    song.measures[5].slots[1].rawText = 'N.C.';
    song.measures[8].timeSignature = { beats: 3, beatType: 4 };
    song.meta.bpm = 104;
    song.audio = {
      sourceType: 'youtube',
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      videoId: 'dQw4w9WgXcQ',
      syncMap: {
        mode: 'per-beat',
        anchorUnrolledIndex: 0,
        anchorBeat: 1,
        latencyOffsetMs: 35,
        timestampsMs: [500, 1000, 1500, 2000],
      },
    };

    const xml = exportToMusicXml(song);
    expect(xml).toContain('<score-partwise version="4.0">');
    expect(xml).toContain('<work-title>O Mar Serenou</work-title>');
    expect(xml).toContain('<rehearsal>A</rehearsal>');
    expect(xml).toContain('<measure-repeat type="start">1</measure-repeat>');
    expect(xml).toContain('cifra-audio-json');

    const imported = importFromMusicXml(xml, song.setlistId, 0);
    expect(imported.meta.title).toBe('O Mar Serenou');
    expect(imported.meta.composer).toBe('Clara Nunes');
    expect(imported.meta.arranger).toBe('Daniel Zivko');
    expect(imported.meta.timeSignature).toEqual({ beats: 2, beatType: 4 });
    expect(imported.measures.length).toBe(song.measures.length);
    expect(imported.measures[0].slots[0].rawText).toBe('D');
    expect(imported.measures[0].slots[1].rawText).toBe('w/A');
    expect(imported.measures[1].repeatSymbol).toBe('one-bar');
    expect(imported.measures[4].section).toBe('A');
    expect(imported.measures[4].leftBarline).toBe('repeat-start');
    expect(imported.measures[4].slots[1].rawText).toBe('breque!');
    expect(imported.measures[5].slots[1].rawText).toBe('N.C.');
    expect(imported.measures[8].timeSignature).toEqual({ beats: 3, beatType: 4 });
    expect(imported.meta.bpm).toBe(104);
    expect(imported.audio?.videoId).toBe('dQw4w9WgXcQ');
    expect(imported.audio?.syncMap?.timestampsMs).toEqual([500, 1000, 1500, 2000]);
  });

  it('imports standard external MusicXML without Cifra extensions', () => {
    const externalXml = `<?xml version="1.0" encoding="UTF-8"?>
      <score-partwise version="4.0">
        <work><work-title>Autumn Leaves</work-title></work>
        <part-list><score-part id="P1"><part-name>Chords</part-name></score-part></part-list>
        <part id="P1">
          <measure number="1">
            <attributes><divisions>24</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
            <harmony><root><root-step>C</root-step></root><kind>minor-seventh</kind></harmony>
            <note><rest measure="yes"/><duration>96</duration></note>
          </measure>
          <measure number="2">
            <harmony><root><root-step>F</root-step></root><kind>dominant</kind></harmony>
            <note><rest measure="yes"/><duration>96</duration></note>
          </measure>
        </part>
      </score-partwise>`;

    const imported = importFromMusicXml(externalXml, 'setlist_1', 0);
    expect(imported.meta.title).toBe('Autumn Leaves');
    expect(imported.measures.length).toBe(2);
    expect(imported.measures[0].slots[0].rawText).toBe('C-7');
    expect(imported.measures[1].slots[0].rawText).toBe('F7');
  });
});
