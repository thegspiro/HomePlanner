// The weather's card (client/src/screens/WeatherConnection.tsx): what it says and offers at rest and in its form.
import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { WeatherFormView, WeatherHomeView, type WeatherFormProps, type WeatherHomeProps } from '../client/src/screens/WeatherConnection.tsx';

const nothing = () => {};
const home = (over: Partial<WeatherHomeProps> = {}) => renderToStaticMarkup(createElement(WeatherHomeView, {
  weather: { place: 'Portland, Oregon', from_house: false }, demo: false, problem: null, busy: false, removing: false,
  onSet: nothing, onRemove: nothing, onConfirmRemove: nothing, onKeep: nothing, ...over,
}));
const places = [
  { name: 'Portland, Oregon', country: 'United States', latitude: 45.52, longitude: -122.68, unit: 'F' as const },
  { name: 'Portland, Maine', country: 'United States', latitude: 43.66, longitude: -70.26, unit: 'F' as const },
];
const form = (over: Partial<WeatherFormProps> = {}) => renderToStaticMarkup(createElement(WeatherFormView, {
  query: 'Portland', places, picked: 1, problem: null, busy: null, onQuery: nothing, onFind: nothing, onPick: nothing, onSave: nothing, onCancel: nothing, ...over,
}));

describe('at rest', () => {
  test('with no town: one button, and whether what shows now is a sample', () => {
    const none = { place: null, from_house: false };
    expect(home({ weather: none })).toContain('Set the location</button>');
    expect(home({ weather: none })).not.toContain('Remove');
    expect(home({ weather: none })).not.toContain('a sample');
    expect(home({ weather: none, demo: true })).toContain('The weather shown now is a sample.');
    expect(home({ weather: { place: null, from_house: true } })).toContain('The forecast comes from Home Assistant.');
  });
  test('with a town: change, remove, whose data it is, and who comes first', () => {
    const out = home();
    for (const words of ['Change the location', '>Remove<', 'href="https://open-meteo.com/"', 'If you connect Home Assistant later']) expect(out).toContain(words);
    expect(home({ weather: { place: 'Portland, Oregon', from_house: true } })).toContain('forecast is used first. This place fills in');
    expect(home({ removing: true })).toContain('Open-Meteo is no longer asked');
    expect(home({ problem: 'Open-Meteo did not answer.' })).toContain('Open-Meteo did not answer.');
  });
});

describe('the form', () => {
  test('says where the words go, and offers what was found with one chosen', () => {
    const out = form();
    for (const words of ['Sent to Open-Meteo', 'Which one is yours?', 'Portland, Oregon', 'Portland, Maine', '>Save<']) expect(out).toContain(words);
    expect(out.match(/checked=""/g)).toHaveLength(1);
  });
  test('before a search there is nothing to save; nothing found says what to try', () => {
    expect(form({ places: null })).not.toContain('>Save<');
    expect(form({ places: null, query: 'P' })).toContain('type="submit" disabled=""');
    expect(form({ places: [] })).toContain('No place by that name.');
    expect(form({ places: [] })).not.toContain('>Save<');
  });
});
