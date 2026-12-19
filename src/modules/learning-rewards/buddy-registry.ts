export const freeBuddyDefinitions = [
  { id: 'timi', name: 'Timi', kind: 'animal', acquisition: 'free' },
] as const

export const paidBuddyDefinitions = [
  {
    id: 'robot',
    name: 'Sunny',
    kind: 'object',
    acquisition: 'redeem',
    initialPricePoints: 30,
  },
  {
    id: 'strawberry',
    name: 'Jam',
    kind: 'food',
    acquisition: 'redeem',
    initialPricePoints: 20,
  },
  {
    id: 'american-shorthair-cat',
    name: 'Miso',
    kind: 'animal',
    acquisition: 'redeem',
    initialPricePoints: 40,
  },
  {
    id: 'dalmatian',
    name: 'Pip',
    kind: 'animal',
    acquisition: 'redeem',
    initialPricePoints: 60,
  },
  {
    id: 'calf',
    name: 'Clover',
    kind: 'animal',
    acquisition: 'redeem',
    initialPricePoints: 70,
  },
  {
    id: 'happy-fox',
    name: 'Amber',
    kind: 'animal',
    acquisition: 'redeem',
    initialPricePoints: 90,
  },
  {
    id: 'panda',
    name: 'Patch',
    kind: 'animal',
    acquisition: 'redeem',
    initialPricePoints: 120,
  },
  {
    id: 'ragdoll-cat',
    name: 'Velvet',
    kind: 'animal',
    acquisition: 'redeem',
    initialPricePoints: 120,
  },
] as const

export const buddyDefinitions = [...freeBuddyDefinitions, ...paidBuddyDefinitions] as const

export const defaultBuddyId = 'timi'
export const basicBuddyFormId = 'base'
export const basicBuddyFormName = 'Original'

export function findFreeBuddy(id: string) {
  return freeBuddyDefinitions.find((buddy) => buddy.id === id)
}

export function findPaidBuddy(id: string) {
  return paidBuddyDefinitions.find((buddy) => buddy.id === id)
}

export function findBuddy(id: string) {
  return buddyDefinitions.find((buddy) => buddy.id === id)
}
