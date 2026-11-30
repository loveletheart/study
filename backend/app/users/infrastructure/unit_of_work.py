"""SQLModel 세션의 커밋과 롤백, 연결 종료를 관리한다."""

from functools import lru_cache
from pathlib import Path
from types import TracebackType

from sqlalchemy.engine import Engine, URL
from sqlalchemy.pool import NullPool
from sqlmodel import Session, create_engine

from app.common.database import connect_database
from app.users.application.unit_of_work import UserUnitOfWork
from app.users.infrastructure.repositories import SQLModelUserRepository


@lru_cache
def _user_engine(database_path: Path) -> Engine:
    """기존 SQLite 연결 설정을 사용하고 유휴 파일 연결은 보관하지 않는다."""
    return create_engine(
        URL.create("sqlite+pysqlite", database=str(database_path)),
        creator=lambda: connect_database(database_path),
        poolclass=NullPool,
    )


class SQLModelUserUnitOfWork(UserUnitOfWork):
    def __init__(self, database_path: Path) -> None:
        self._engine = _user_engine(database_path)

    def __enter__(self) -> "SQLModelUserUnitOfWork":
        self._session = Session(self._engine)
        self.users = SQLModelUserRepository(self._session)
        return self

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc_value: BaseException | None,
        traceback: TracebackType | None,
    ) -> None:
        try:
            self._session.rollback()
        finally:
            self._session.close()

    def commit(self) -> None:
        self._session.commit()
