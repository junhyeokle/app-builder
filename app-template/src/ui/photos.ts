// Sample photos (Pexels License, see assets/ui/CREDITS.md). For example screens and, only when a request clearly
// fits (a cafe menu, a stay, a place), as optional seed pictures: <ImageSlot source={samplePhotos.coffee} ... />.
// Never the only content of a feature: real apps show the user's own pictures or the drawn placeholder.
export const samplePhotos = {
  coffee: require('../../assets/ui/photo-coffee.jpg') as number,
  dessert: require('../../assets/ui/photo-dessert.jpg') as number,
  bread: require('../../assets/ui/photo-bread.jpg') as number,
  meal: require('../../assets/ui/photo-meal.jpg') as number,
  drink: require('../../assets/ui/photo-drink.jpg') as number,
  room: require('../../assets/ui/photo-room.jpg') as number,
  place: require('../../assets/ui/photo-place.jpg') as number,
  city: require('../../assets/ui/photo-city.jpg') as number,
  object: require('../../assets/ui/photo-object.jpg') as number,
  nature: require('../../assets/ui/photo-nature.jpg') as number,
};
export type SamplePhoto = keyof typeof samplePhotos;
