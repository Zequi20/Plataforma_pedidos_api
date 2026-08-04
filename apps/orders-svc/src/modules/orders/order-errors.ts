import { HttpError } from '@apipedidos/shared';

export interface UnavailableCatalogItem {
  productId: number;
  name?: string;
  availabilityStatus?: string;
}

const availabilityReason = (status: string | undefined): string => {
  switch (status) {
    case 'PAUSED':
      return 'Pausado temporalmente por el comercio';
    case 'OUT_OF_STOCK':
      return 'Sin stock';
    case 'INACTIVE':
      return 'Inactivo y retirado del catálogo';
    case 'NOT_FOUND':
      return 'Ya no existe en el catálogo';
    default:
      return 'No disponible para comprar';
  }
};

const unavailableItemDescription = (item: UnavailableCatalogItem): string => {
  const label = item.name?.trim() || `Producto ${item.productId}`;
  return `${label}: ${availabilityReason(item.availabilityStatus)}`;
};

const unavailableItemsDetail = (items: UnavailableCatalogItem[]): string => {
  const descriptions = Array.from(new Set(items.map(unavailableItemDescription)));

  if (descriptions.length === 1) {
    return `${descriptions[0]}. Actualiza el carrito y elimina o reemplaza este producto para continuar.`;
  }

  if (descriptions.length > 1) {
    return `Estos productos no se pueden comprar: ${descriptions.join('; ')}. Actualiza el carrito y elimínalos o reemplázalos para continuar.`;
  }

  return items.length === 1
    ? 'Un producto de tu carrito ya no está disponible. Actualiza el carrito y elimínalo o reemplázalo para continuar.'
    : 'Algunos productos de tu carrito ya no están disponibles. Actualiza el carrito y elimínalos o reemplázalos para continuar.';
};

export const unavailableCatalogItemsError = (items: UnavailableCatalogItem[]): HttpError =>
  new HttpError(409, {
    type: 'urn:y4pido:problem:cart-products-unavailable',
    title: 'Productos no disponibles',
    detail: unavailableItemsDetail(items),
    extensions: {
      code: 'CART_PRODUCTS_UNAVAILABLE',
      unavailableProducts: items,
    },
  });
