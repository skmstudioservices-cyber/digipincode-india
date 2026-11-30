// District datasets, moved here 1 December 2026 from the retired
// `digipincode-static` repo so there is one source of truth for district data.
//
// Shape (one file per district):
//   district  { name, slug, state, state_slug }
//   villages  [{ lgd_code, name, pincode, population, slug, tehsil }]
//   pincodes  [{ delivery, office_name, office_type, pincode, taluk }]
//
// Solan is the first district: 2,000 villages across 31 post offices, real data.
// Add a district by dropping `<slug>.json` in this folder and registering it
// below. The district page template that consumes it is archived at
// skm-lab: /builds/ (archive/digipincode-district-preview) — A-Z jump bar,
// filter, tehsil grouping, breadcrumbs.

import solanData from './solan.json';

export interface DistrictVillage {
  lgd_code: string | null;
  name: string;
  pincode: string | null;
  population: number | null;
  slug: string;
  tehsil: string | null;
}

export interface DistrictPostOffice {
  delivery: string;
  office_name: string;
  office_type: string;
  pincode: string;
  taluk: string | null;
}

export interface DistrictDataset {
  district: { name: string; slug: string; state: string; state_slug: string };
  villages: DistrictVillage[];
  pincodes: DistrictPostOffice[];
}

export const districts: DistrictDataset[] = [solanData as DistrictDataset];

export function getDistrict(slug: string): DistrictDataset | undefined {
  return districts.find((d) => d.district.slug === slug);
}
