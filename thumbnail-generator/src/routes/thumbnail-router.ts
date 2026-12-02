import { Router, json } from "express";
import Middlewares from "../middlewares/middlewares.js";
import type { ThumbnailRouterDependencies } from "../types/thumbnail/thumbnail-router.js";

export default function createThumbnailRouter({ thumbnailController }: ThumbnailRouterDependencies): Router {
    const router = Router();
    const { routeNotFound } = Middlewares;

    router.post("/batches", json(), thumbnailController.registerBatch);
    router.post<{ id: string }>("/:id", thumbnailController.create);

    router.use(routeNotFound);

    return router;
}
