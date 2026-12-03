import { CarbonGridRegion } from '../types';

export const CARBON_GRID_REGIONS: CarbonGridRegion[] = [
  {
    code: 'IT',
    name: 'Italy (Italia)',
    flag: '🇮🇹',
    gCO2PerKWh: 230,
    defaultCostPerKWh: 0.28,
    currency: 'EUR',
    currencySymbol: '€'
  },
  {
    code: 'FR',
    name: 'France (Clean Nuclear/Hydro)',
    flag: '🇫🇷',
    gCO2PerKWh: 55,
    defaultCostPerKWh: 0.25,
    currency: 'EUR',
    currencySymbol: '€'
  },
  {
    code: 'DE',
    name: 'Germany (Deutschland)',
    flag: '🇩🇪',
    gCO2PerKWh: 380,
    defaultCostPerKWh: 0.36,
    currency: 'EUR',
    currencySymbol: '€'
  },
  {
    code: 'GB',
    name: 'United Kingdom',
    flag: '🇬🇧',
    gCO2PerKWh: 160,
    defaultCostPerKWh: 0.32,
    currency: 'GBP',
    currencySymbol: '£'
  },
  {
    code: 'ES',
    name: 'Spain (España)',
    flag: '🇪🇸',
    gCO2PerKWh: 140,
    defaultCostPerKWh: 0.22,
    currency: 'EUR',
    currencySymbol: '€'
  },
  {
    code: 'US-AVG',
    name: 'United States (National Avg)',
    flag: '🇺🇸',
    gCO2PerKWh: 370,
    defaultCostPerKWh: 0.17,
    currency: 'USD',
    currencySymbol: '$'
  },
  {
    code: 'US-CA',
    name: 'United States (California)',
    flag: '🇺🇸',
    gCO2PerKWh: 210,
    defaultCostPerKWh: 0.30,
    currency: 'USD',
    currencySymbol: '$'
  },
  {
    code: 'NO',
    name: 'Norway / Scandinavia (Hydro/Wind)',
    flag: '🇳🇴',
    gCO2PerKWh: 25,
    defaultCostPerKWh: 0.15,
    currency: 'EUR',
    currencySymbol: '€'
  },
  {
    code: 'JP',
    name: 'Japan (日本)',
    flag: '🇯🇵',
    gCO2PerKWh: 440,
    defaultCostPerKWh: 0.21,
    currency: 'USD',
    currencySymbol: '$'
  },
  {
    code: 'GLOBAL',
    name: 'Global Average Mix',
    flag: '🌍',
    gCO2PerKWh: 475,
    defaultCostPerKWh: 0.20,
    currency: 'USD',
    currencySymbol: '$'
  }
];
