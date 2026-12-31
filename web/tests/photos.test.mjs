import test from 'node:test'
import assert from 'node:assert/strict'
import {dayGroups, movie} from '../src/lib/photos.ts'

test('album membership is path-based, favorites and tag search combine with dates', () => {
  const first = {path:'2024/01/01/file.jpg',name:'Snow.jpg',favorite:false,tags:'Hike, Family',captured:'2024-01-01'}
  const second = {...first,path:'2024/01/02/file.jpg',favorite:true,captured:'2024-01-02'}
  const photos = [first,second]
  assert.deepEqual([...dayGroups(photos,{paths:[first.path]},false,'').values()],[[first]])
  assert.equal(dayGroups(photos,{paths:[]},false,'').size,0)
  assert.deepEqual([...dayGroups(photos,undefined,true,'HIKE family snow 2024/01').values()],[[second]])
  assert.equal(dayGroups(photos,undefined,true,'01-01').size,0)
  assert.equal(movie("IMG.MOV"),true)
  assert.equal(movie("IMG.mp4.jpg"),false)
})
