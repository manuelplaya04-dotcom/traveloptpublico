"""Presupuesto de búsquedas de SerpApi por corrida: la cuota (250/mes, vuelos + hoteles) no admite planes grandes.

Google Flights y Google Hotels cotizan UNA fecha (o un par check-in/check-out) por búsqueda: no hay rangos. Lo que se
puede achicar es el espacio de búsqueda. Antes de extraer se cuenta cuántas búsquedas haría falta pagar (solo las que
NO están frescas en caché: lo cacheado es gratis) y, si superan el presupuesto, se recorta en este orden hasta entrar:

1. ``flex``: solo la fecha de ida elegida (sin los días de flexibilidad).
2. ``overnight``: sin la opción de salir la noche anterior.
3. ``rentals``: solo hoteles (sin la búsqueda extra de alquileres para grupos). Solo si un hotel puede cumplir lo
   pedido: con "exigir cocina" (los hoteles casi nunca la informan) o más baños o dormitorios que habitaciones
   necesita el grupo, sacar los alquileres deja la búsqueda sin alojamiento posible, y eso no es buscar menos
   combinaciones sino cambiar la respuesta (incidente del 2026-12-09: Nueva York sin alojamiento con cocina).
4. ``order``: si se pidió optimizar el orden de la ruta (``fixed_order: false``), solo el orden en que se eligieron los
   destinos. Probar todos los órdenes multiplica los tramos y las estadías a cotizar (2 ciudades: ~el doble; 3: ~5
   veces), así que es lo último que se resigna y solo si lo demás no alcanzó.

Cada recorte queda en ``summary.quota_narrowed`` y la web lo explica. Las restricciones duras no se tocan: se buscan
menos combinaciones, no se aceptan opciones que no cumplan. Extracción y optimizador usan la misma solicitud efectiva
(``effective_request``), así el embudo nunca culpa a "sin vuelos" de una fecha que no se consultó.
"""
from __future__ import annotations

from typing import Any

from app.domain.models import TripRequest
from app.providers.hotels import RENTALS_FROM_PAX, ROOM_GUESTS

STEPS: tuple[str, ...] = ("flex", "overnight", "rentals", "order")


def narrow(req: TripRequest, steps: list[str] | tuple[str, ...]) -> TripRequest:
    if not steps:
        return req
    update: dict[str, Any] = {}
    if "flex" in steps:
        update["first_checkin_to"] = req.first_checkin_from
    if "overnight" in steps:
        update["constraints"] = req.constraints.model_copy(update={"allow_overnight_outbound": False})
    if "order" in steps and not req.fixed_order:
        update["fixed_order"] = True
    return req.model_copy(update=update) if update else req


def narrowed_steps(summary: dict | None) -> list[str]:
    return [s for s in (summary or {}).get("quota_narrowed", []) if s in STEPS]


def effective_request(req: TripRequest, summary: dict | None) -> TripRequest:
    """La solicitud que realmente se busca y optimiza (la original, con los recortes de cuota aplicados)."""
    return narrow(req, narrowed_steps(summary))


def hotels_can_comply(req: TripRequest) -> bool:
    """¿Una combinación de habitaciones estándar de hotel puede cumplir las condiciones de alojamiento? Mismo modelo
    que el adaptador (providers/hotels.py): habitaciones de 2 huéspedes con 1 baño y 1 dormitorio, cocina no informada."""
    c, rooms = req.constraints, -(-req.pax // ROOM_GUESTS)
    return not c.require_kitchen and c.min_bathrooms <= rooms and c.min_bedrooms <= rooms


def applicable_steps(req: TripRequest) -> tuple[str, ...]:
    """Recortes que cambian algo en esta solicitud sin cambiar la respuesta: con el orden fijo no hay orden que
    resignar; sin alquileres en juego (grupo chico, sin alojamiento) o si solo un alquiler puede cumplir, los
    alquileres no se resignan (y no se informa)."""
    rentals = req.services.lodging and req.pax >= RENTALS_FROM_PAX and hotels_can_comply(req)
    return tuple(s for s in STEPS if (s != "order" or not req.fixed_order) and (s != "rentals" or rentals))
