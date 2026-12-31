import assert from 'node:assert/strict'
import test from 'node:test'
import {pairingChallenge} from '../src/lib/device.ts'

test('device challenge survives an OIDC redirect in the same tab for ten minutes', () => {
  const values = new Map()
  const storage = {
    getItem: key => values.get(key),
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key)
  }
  const proof = '0123456789abcdef'.repeat(4)
  assert.equal(pairingChallenge('', storage, 0), null)
  assert.equal(pairingChallenge('#device=' + proof, storage, 0), proof)
  assert.equal(pairingChallenge('', storage, 599999), proof)
  assert.equal(pairingChallenge('', storage, 600000), null)
  assert.equal(pairingChallenge('#device=' + proof + '&callback=bad', storage, 1), null)
  assert.equal(pairingChallenge('', storage, 1), null)
})
