import { env } from '../../env';

export interface GeoPoint {
  latitude: number;
  longitude: number;
}

const EARTH_RADIUS_KM = 6371;

const toRadians = (degrees: number): number => (degrees * Math.PI) / 180;

export const calculateStraightLineDistanceKm = (
  origin: GeoPoint,
  destination: GeoPoint,
): number => {
  const latitudeDelta = toRadians(destination.latitude - origin.latitude);
  const longitudeDelta = toRadians(destination.longitude - origin.longitude);
  const originLatitude = toRadians(origin.latitude);
  const destinationLatitude = toRadians(destination.latitude);

  const haversine =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(originLatitude) * Math.cos(destinationLatitude) * Math.sin(longitudeDelta / 2) ** 2;

  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(haversine));
};

export const estimateCustomDeliveryCost = (origin: GeoPoint, destination: GeoPoint): number => {
  const distanceKm = calculateStraightLineDistanceKm(origin, destination);
  return Math.round(env.CUSTOM_DELIVERY_BASE_COST + distanceKm * env.CUSTOM_DELIVERY_COST_PER_KM);
};

export interface CustomDeliveryQuote {
  distanceKm: number;
  estimatedDeliveryCost: number;
}

export const quoteCustomDelivery = (
  origin: GeoPoint,
  destination: GeoPoint,
): CustomDeliveryQuote => ({
  distanceKm: Math.round(calculateStraightLineDistanceKm(origin, destination) * 10) / 10,
  estimatedDeliveryCost: estimateCustomDeliveryCost(origin, destination),
});
